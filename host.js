// dsh-plugin-circuitikz — Host half (permanent composition form)
// Mounted from cordis.patch.yml as package "dsh-plugin-circuitikz".
// Exposes POST /circuitikz/render {code, theme} -> {ok, svgBase64, widthPt, heightPt, error?, logTail?}
export const name = 'dsh-plugin-circuitikz'
export const inject = ['webServer', 'shell']
export function apply(ctx) {
  const fs = ctx.get('fs')
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const workspaceRoot = (sandboxPolicy !== undefined && typeof sandboxPolicy.workspaceRoot === 'string')
    ? sandboxPolicy.workspaceRoot.replace(/\/+$/, '') : '/tmp'
  const scratch = workspaceRoot + '/.dsh-circuitikz'

  const FORBIDDEN = [
    { re: /\\write18/, name: '\\write18' },
    { re: /\\input\s*[{ ]/, name: '\\input' },
    { re: /\\openin/, name: '\\openin' },
    { re: /\\openout/, name: '\\openout' },
    { re: /\\includegraphics/, name: '\\includegraphics' },
    { re: /\\verbatiminput/, name: '\\verbatiminput' },
    { re: /\\lstinputlisting/, name: '\\lstinputlisting' },
    { re: /\\graphicspath/, name: '\\graphicspath' },
    { re: /\\(addplot|pgfplotstableread|pgfplotstablesave)/, name: 'pgfplots 文件访问' },
    { re: /\\tikzexternalize/, name: '\\tikzexternalize' },
  ]

  const cache = new Map()
  let queue = Promise.resolve()

  async function runIn(dir, command, env) {
    const spec = ctx.shell.resolve({ command, workdir: dir, timeoutMs: 20000, stdoutMaxBytes: 200000, env })
    return await ctx.shell.run(spec)
  }

  async function writeText(path, content) {
    if (fs !== undefined) {
      const target = await fs.resolve(path)
      await fs.writeText(target, content)
      return
    }
    const spec = ctx.shell.resolve({ command: 'cat > ' + JSON.stringify(path), workdir: workspaceRoot, timeoutMs: 20000, stdin: content })
    const r = await ctx.shell.run(spec)
    if (r.exitCode !== 0) throw new Error('write failed: exit ' + String(r.exitCode))
  }

  async function readText(path) {
    if (fs !== undefined) {
      const target = await fs.resolve(path)
      return await fs.readText(target)
    }
    const spec = ctx.shell.resolve({ command: 'cat ' + JSON.stringify(path), workdir: workspaceRoot, timeoutMs: 20000, stdoutMaxBytes: 4 * 1024 * 1024 })
    const r = await ctx.shell.run(spec)
    if (r.exitCode !== 0) return undefined
    return r.stdout.text
  }

  function extractLog(stdout, stderr) {
    const all = String(stdout || '') + '\n' + String(stderr || '')
    const lines = all.split('\n').filter((line) => /^!|^l\.|error|Error|Fatal|not found|Emergency|Undefined control/.test(line)).slice(0, 12)
    const text = lines.join('\n')
    return text.length > 2400 ? text.slice(0, 2400) : text
  }

  function extractBody(code) {
    const env = /\\begin\{(circuitikz|tikzpicture)\}(\[[^\]]*\])?([\s\S]*?)\\end\{\1\}/.exec(code)
    if (env !== null) return { body: env[3], options: env[2] === undefined ? '' : env[2] }
    if (/\\documentclass|\\begin\{document\}/.test(code)) {
      return { error: '请只提供电路代码（circuitikz/tikzpicture 环境内容或纯绘图命令），不要包含完整 LaTeX 文档。' }
    }
    return { body: code, options: '' }
  }

  function buildTex(body, options, theme) {
    const colorLine = theme === 'dark' ? '\\color[rgb]{0.90,0.91,0.93}\n' : ''
    return '\\documentclass[border=4pt]{standalone}\n' +
      '\\usepackage[RPvoltages]{circuitikz}\n' +
      '\\usepackage{amsmath,amssymb}\n' +
      '\\usetikzlibrary{calc,arrows.meta,positioning,shapes.geometric,decorations.pathmorphing,decorations.markings,patterns,fit,quotes}\n' +
      '\\begin{document}\n' +
      colorLine +
      '\\begin{circuitikz}' + options + '\n' +
      body + '\n' +
      '\\end{circuitikz}\n' +
      '\\end{document}\n'
  }

  async function renderOnce(code, theme) {
    try {
      const parsed = extractBody(code)
      if (parsed.error !== undefined) return { ok: false, error: parsed.error }
      if (parsed.body.length > 32000) return { ok: false, error: '代码过长（超过 32KB）' }
      for (const f of FORBIDDEN) {
        if (f.re.test(parsed.body)) return { ok: false, error: '包含被禁用的命令 ' + f.name + '（禁止文件与外部命令访问）' }
      }
      const cacheKey = theme + '\u0000' + parsed.options + '\u0000' + parsed.body
      const hit = cache.get(cacheKey)
      if (hit !== undefined) return { ok: true, svgBase64: hit.svgBase64, widthPt: hit.widthPt, heightPt: hit.heightPt }

      const tex = buildTex(parsed.body, parsed.options, theme)
      await runIn(workspaceRoot, 'mkdir -p .dsh-circuitikz && rm -f .dsh-circuitikz/circuit.*', undefined)
      await writeText(scratch + '/circuit.tex', tex)
      const env = { openin_any: 'p', openout_any: 'p', TEXMFOUTPUT: scratch }
      const compileCmd = 'xelatex -interaction=nonstopmode -halt-on-error -file-line-error -no-shell-escape circuit.tex'
      let r = await runIn(scratch, compileCmd, env)
      if (r.exitCode === 0) r = await runIn(scratch, compileCmd, env)
      if (r.exitCode !== 0) {
        return { ok: false, error: 'LaTeX 编译失败', logTail: extractLog(r.stdout.text, r.stderr.text) }
      }
      const conv = await runIn(scratch, 'pdftocairo -svg circuit.pdf circuit.svg', undefined)
      if (conv.exitCode !== 0) {
        return { ok: false, error: 'PDF→SVG 转换失败', logTail: extractLog(conv.stdout.text, conv.stderr.text) }
      }
      const svg = await readText(scratch + '/circuit.svg')
      if (typeof svg !== 'string' || svg.length < 40) {
        return { ok: false, error: 'SVG 输出缺失或为空' }
      }
      const size = /width="([\d.]+)pt"\s+height="([\d.]+)pt"/.exec(svg)
      const entry = {
        svgBase64: btoa(svg),
        widthPt: size !== null ? Number(size[1]) : null,
        heightPt: size !== null ? Number(size[2]) : null,
      }
      if (cache.size >= 64) cache.delete(cache.keys().next().value)
      cache.set(cacheKey, entry)
      return { ok: true, svgBase64: entry.svgBase64, widthPt: entry.widthPt, heightPt: entry.heightPt }
    } catch (e) {
      return { ok: false, error: '渲染异常：' + String(e && e.message ? e.message : e) }
    }
  }

  function enqueue(code, theme) {
    const job = queue.then(() => renderOnce(code, theme))
    queue = job.then(() => undefined, () => undefined)
    return job
  }

  ctx.webServer.register({
    kind: 'exact',
    path: '/circuitikz/render',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.setHeader('content-type', 'text/plain; charset=utf-8')
          res.end('POST only')
          return
        }
        let raw = ''
        for await (const chunk of req) {
          raw += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
          if (raw.length > 2 * 1024 * 1024) break
        }
        let args = {}
        try { args = raw.trim() === '' ? {} : JSON.parse(raw) } catch (e) { args = {} }
        const code = typeof args.code === 'string' ? args.code : ''
        const theme = args.theme === 'dark' ? 'dark' : 'light'
        const result = code.trim() === '' ? { ok: false, error: '空代码' } : await enqueue(code, theme)
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(result))
      } catch (e) {
        try {
          res.statusCode = 500
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: '内部错误：' + String(e && e.message ? e.message : e) }))
        } catch (e2) { /* response already sent */ }
      }
    },
  })

  console.log('[circuitikz] host route ready: /circuitikz/render scratch=' + scratch)
}
