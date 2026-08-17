// dsh_plugin_latex — circuitikz-render Client half (circt-1/pkg-3, verified running)
// 这是 cordis_define 所需的 Client 函数体（返回 Cordis Plugin），
// 重启后重新 cordis_define + cordis_run 即可恢复。
return {
  apply(ctx) {
    const slots = ctx.get('slots')
    if (slots === undefined) return
    const conversationEvents = ctx.get('conversationEvents')
    const theme = ctx.get('theme')

    const FENCE_LANGS = new Set(['circuitikz', 'tikz', 'circuit', 'latex', 'tex'])

    function captionBefore(text, index) {
      const lines = text.slice(0, index).split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim()
        if (line === '') continue
        if (line.startsWith('```')) break
        if (line.length <= 100) return line.replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '')
        break
      }
      return undefined
    }

    function extractFences(text) {
      const out = []
      if (typeof text !== 'string') return out
      const spans = []
      const fenced = /```([A-Za-z0-9_+-]*)[^\S\n]*\n?([\s\S]*?)```/g
      let m
      while ((m = fenced.exec(text)) !== null) {
        const lang = (m[1] || '').toLowerCase()
        const code = m[2].replace(/^\n/, '').replace(/\n$/, '')
        if (!FENCE_LANGS.has(lang)) continue
        if ((lang === 'latex' || lang === 'tex') && !/\\begin\{(circuitikz|tikzpicture)\}/.test(code)) continue
        spans.push([m.index, fenced.lastIndex])
        out.push({ lang: lang === 'circuit' ? 'circuitikz' : lang, code, caption: captionBefore(text, m.index) })
      }
      const raw = /\\begin\{(circuitikz|tikzpicture)\}(\[[^\]]*\])?([\s\S]*?)\\end\{\1\}/g
      while ((m = raw.exec(text)) !== null) {
        if (spans.some((pair) => m.index >= pair[0] && m.index < pair[1])) continue
        const wrapped = '\\begin{' + m[1] + '}' + (m[2] === undefined ? '' : m[2]) + m[3] + '\\end{' + m[1] + '}'
        out.push({ lang: 'circuitikz', code: wrapped, caption: captionBefore(text, m.index) })
      }
      return out
    }

    const circuitDefinition = {
      kind: 'circuitikz',
      match(event) {
        if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
        if (event.type === 'assistant/message') return { id: String(event.data.turn), role: 'update' }
        return null
      },
      start(context, match) {
        return { turn: match.event.data.turn, fences: [] }
      },
      update(context, match) {
        if (match.event.type !== 'assistant/message') return context.state
        const content = match.event.data.message !== undefined && match.event.data.message.content
        if (!Array.isArray(content)) return context.state
        let fences = context.state.fences
        let changed = false
        for (const block of content) {
          if (block.type !== 'text' || typeof block.text !== 'string') continue
          for (const f of extractFences(block.text)) {
            if (!fences.some((x) => x.code === f.code)) {
              fences = fences.concat([f])
              changed = true
            }
            if (fences.length >= 12) break
          }
          if (fences.length >= 12) break
        }
        return changed ? { turn: context.state.turn, fences } : context.state
      },
      buildLocationData(context, scope) {
        if (scope !== 'turn' || context.state === undefined) return null
        return { kind: 'turn', turn: context.state.turn, key: 'circuitikz', value: { fences: context.state.fences } }
      },
    }
    if (conversationEvents !== undefined) {
      conversationEvents.register(circuitDefinition)
      console.log('[circuitikz] conversation definition registered')
    }

    function selectCircuits(owner) {
      const mine = owner.turn.data.get('circuitikz')
      let fences = mine !== undefined && Array.isArray(mine.fences) ? mine.fences.slice() : []
      if (fences.length === 0) {
        const tt = owner.turn.data.get('turn-tail')
        const closing = tt !== undefined ? tt.closing : undefined
        if (closing !== undefined && Array.isArray(closing.blocks)) {
          for (const b of closing.blocks) {
            if (b.kind === 'text') fences = fences.concat(extractFences(b.text))
          }
        }
      }
      if (fences.length === 0) return null
      return { fences, seq: owner.seq, turn: owner.turn.turn }
    }

    function CircuitFigure(props) {
      const [state, setState] = React.useState({ phase: 'loading' })
      React.useEffect(() => {
        let alive = true
        host.call('circuit.render', { code: props.code, theme: props.theme }).then((r) => {
          if (!alive) return
          if (r !== null && typeof r === 'object' && r.ok === true && typeof r.svgBase64 === 'string') {
            setState({ phase: 'done', src: 'data:image/svg+xml;base64,' + r.svgBase64 })
          } else {
            setState({
              phase: 'error',
              error: r !== null && typeof r === 'object' && typeof r.error === 'string' ? r.error : 'unknown',
              logTail: r !== null && typeof r === 'object' && typeof r.logTail === 'string' ? r.logTail : '',
            })
          }
        }).catch((e) => {
          if (alive) setState({ phase: 'error', error: String(e && e.message ? e.message : e) })
        })
        return () => { alive = false }
      }, [props.code, props.theme])

      const children = [React.createElement('div', { key: 'body', className: 'cir-body' },
        state.phase === 'loading'
          ? React.createElement('div', { className: 'cir-loading' }, '渲染中…')
          : state.phase === 'error'
            ? React.createElement('div', { className: 'cir-error' },
                'CircuitikZ 渲染失败：' + state.error,
                state.logTail !== '' ? React.createElement('pre', { className: 'cir-log' }, state.logTail) : null)
            : React.createElement('img', { className: 'cir-img', src: state.src, alt: '电路图' }))]
      if (typeof props.caption === 'string' && props.caption !== '') {
        children.push(React.createElement('div', { key: 'cap', className: 'cir-caption' }, props.caption))
      }
      return React.createElement('figure', { className: 'cir-fig' }, children)
    }

    function CircuitGallery(props) {
      const matched = props.matched !== null && typeof props.matched === 'object' ? props.matched : { fences: [], seq: undefined, turn: undefined }
      const [themeInfo, setThemeInfo] = React.useState(() => (typeof props.getTheme === 'function' ? props.getTheme() : { active: { colorScheme: 'light' } }))
      React.useEffect(() => {
        if (typeof props.subscribeTheme !== 'function') return undefined
        return props.subscribeTheme((snapshot) => {
          if (snapshot !== null && snapshot !== undefined) setThemeInfo(snapshot)
        })
      }, [props.subscribeTheme])

      const useSession = props.useSession
      const legacy = typeof useSession === 'function'
        ? useSession((s) => (s !== null && s !== undefined && s.chat !== undefined ? s.chat.legacy : undefined))
        : undefined

      const seen = new Set()
      const items = []
      const push = (f) => {
        if (seen.has(f.code)) return
        seen.add(f.code)
        items.push(f)
      }
      const base = Array.isArray(matched.fences) ? matched.fences : []
      for (const f of base) push(f)
      if (legacy !== undefined && legacy !== null) {
        const prevEnd = legacy.turnEnds !== undefined && typeof legacy.turnEnds.get === 'function' ? (legacy.turnEnds.get(matched.turn - 1) ?? -1) : -1
        const endSeq = typeof matched.seq === 'number' ? matched.seq : Number.MAX_SAFE_INTEGER
        for (const node of legacy.nodes !== undefined ? legacy.nodes : []) {
          if (typeof node.seq !== 'number' || node.seq <= prevEnd || node.seq > endSeq) continue
          if (node.kind === 'assistant') {
            for (const b of Array.isArray(node.blocks) ? node.blocks : []) {
              if (b.kind === 'text') for (const f of extractFences(b.text)) push(f)
            }
          } else if (node.kind === 'user') {
            for (const b of Array.isArray(node.content) ? node.content : []) {
              if (b.type === 'text') for (const f of extractFences(b.text)) push(f)
            }
          }
          if (items.length >= 12) break
        }
      }
      if (items.length === 0) return null

      const info = themeInfo !== null && typeof themeInfo === 'object' ? themeInfo : { active: { colorScheme: 'light' } }
      const scheme = info.active !== undefined ? info.active.colorScheme : 'light'
      const themeParam = scheme === 'dark' ? 'dark' : 'light'
      return React.createElement('div', { className: 'cir-gallery' },
        React.createElement('div', { className: 'cir-title' }, 'CircuitikZ 电路图'),
        items.map((f, i) => React.createElement(CircuitFigure, { key: 'cir-' + i, code: f.code, caption: f.caption, theme: themeParam })))
    }

    slots.inject('conversation.chat.turnTail', () => slots.register({
      name: 'conversation.chat.turnTail',
      select: selectCircuits,
      inject: () => ({
        getTheme: theme !== undefined ? () => theme.getTheme() : undefined,
        subscribeTheme: (fn) => ctx.on('theme/change', fn),
      }),
    }, CircuitGallery))

    styles.insert('.cir-gallery{margin-top:14px;display:flex;flex-direction:column;gap:12px}.cir-title{font-size:12px;color:var(--dsw-alias-label-tertiary,#999)}.cir-fig{margin:0}.cir-body{line-height:0}.cir-img{max-width:100%;height:auto;display:block;border:1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.25));border-radius:8px;padding:6px;box-sizing:border-box;background:transparent}.cir-caption{font-size:12px;color:var(--dsw-alias-label-tertiary,#999);margin-top:6px;line-height:1.4}.cir-loading{font-size:13px;color:var(--dsw-alias-label-tertiary,#999);line-height:1.4}.cir-error{font-size:13px;color:#e5484d;border:1px solid rgba(229,72,77,.35);border-radius:8px;padding:8px 10px;line-height:1.5}.cir-log{font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:120px;overflow:auto;margin:6px 0 0;color:var(--dsw-alias-label-secondary,#777);line-height:1.4}')

    console.log('[circuitikz] client applied')
  },
}
