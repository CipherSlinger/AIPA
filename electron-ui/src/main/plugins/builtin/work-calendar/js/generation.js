/**
 * AI report generation (replaces the aPaaS capabilityClient stream):
 * material → prompt template → Codex stream → create / overwrite report.
 */
(function () {
  'use strict'

  var WC = window.WC
  var D = WC.date
  var store = WC.store

  var INSTRUCTIONS =
    WC.L('你是嵌入在「工作日历」桌面插件中的报告写作助手。', 'You are a report-writing assistant embedded in the "Work Calendar" desktop plugin. ') +
    WC.L('只根据用户消息中提供的素材撰写报告，直接输出 Markdown 格式的报告正文，', 'Write the report only from the material provided in the user message and output the report body directly in Markdown. ') +
    WC.L('不要输出任何前言、说明或结束语。不要执行命令、读取文件或调用任何工具。', 'Do not add any preamble, explanation or closing remarks. Do not run commands, read files or call any tools.')

  /**
   * The weekly report also carries the person-day allocation, because the
   * report is the best summary of what the week actually consisted of. It is
   * appended to the system instructions (not the prompt template) so a user's
   * custom weekly template still gets it. Monthly reports never emit a block.
   */
  var WEEKLY_INSTRUCTIONS =
    WC.L('对于周报，在 Markdown 正文结束后附加且仅附加一个机器可读的人天分配块，',
      'For a weekly report, append exactly one machine-readable person-days block after the Markdown body, ') +
    WC.L('格式严格如下（块内是 JSON 数组）：<!--aipa:person-days 换行 [{"workDesc":"…","days":2}] 换行 -->。',
      'in exactly this format (the block contains a JSON array): <!--aipa:person-days, a newline, [{"workDesc":"…","days":2}], a newline, then -->. ') +
    WC.L('按不同的工作方向列条目，不是按任务、也不是按天；workDesc 是简短名词短语，使用与报告正文相同的语言；',
      'List one entry per distinct stream of work — not per task and not per day; workDesc is a short noun phrase in the same language as the report; ') +
    WC.L('days 为 0.5 的倍数，所有条目合计必须正好为 5（一个五天工作周）。正文中不要提及这个块。',
      'days is a number in 0.5 steps and all entries must sum to exactly 5 (a five-day week). Do not mention this block in the prose.')

  function instructionsFor(reportType) {
    return reportType === 'weekly' ? INSTRUCTIONS + '\n\n' + WEEKLY_INSTRUCTIONS : INSTRUCTIONS
  }

  var PERSON_DAYS_BLOCK = /<!--\s*aipa:person-days\s*([\s\S]*?)-->/g

  /** Strip every complete person-days block and collapse the gap it leaves. */
  function stripPersonDaysBlocks(text) {
    return String(text == null ? '' : text)
      .replace(/<!--\s*aipa:person-days\s*[\s\S]*?-->/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  /**
   * Parse the last valid person-days block. The model may echo examples or get
   * chatty, so every block is considered newest-first; a malformed one is
   * skipped rather than failing the report. All blocks are stripped from the
   * prose whether or not one is valid, so exports and previews never show
   * machine markup.
   *
   * @returns {{ ok: true, entries: Array<{workDesc:string,days:number}>, total: number, content: string }
   *          | { ok: false, reason: string, content: string, detail?: object }}
   */
  function extractPersonDays(text) {
    var raw = String(text == null ? '' : text)
    var blocks = []
    var m
    PERSON_DAYS_BLOCK.lastIndex = 0
    while ((m = PERSON_DAYS_BLOCK.exec(raw)) !== null) blocks.push(m[1])
    var content = stripPersonDaysBlocks(raw)
    if (!blocks.length) return { ok: false, reason: 'no_block', content: content }
    var lastFailure = null
    for (var i = blocks.length - 1; i >= 0; i--) {
      var parsed
      try {
        parsed = JSON.parse(blocks[i].trim())
      } catch (err) {
        if (!lastFailure) lastFailure = { reason: 'json' }
        continue
      }
      var check = store.checkPersonDays(parsed)
      if (check.ok) return { ok: true, entries: check.entries, total: check.sum, content: content }
      if (!lastFailure) lastFailure = check
    }
    return { ok: false, reason: lastFailure.reason, detail: lastFailure, content: content }
  }

  /** Live stream text without a complete or still-streaming person-days block. */
  function displayReportText(text) {
    var s = stripPersonDaysBlocks(text)
    var cut = s.search(/<!--\s*aipa/i)
    if (cut !== -1) s = s.slice(0, cut)
    return s.replace(/\s+$/, '')
  }

  var PERSON_DAYS_FAIL_REASON = {
    json: WC.L('周报已保存，但人天分配块不是合法 JSON，已丢弃。', 'The report was saved, but its person-days block was not valid JSON and was discarded.'),
    not_array: WC.L('周报已保存，但人天分配块不是数组，已丢弃。', 'The report was saved, but its person-days block was not an array and was discarded.'),
    empty: WC.L('周报已保存，但人天分配块为空，已丢弃。', 'The report was saved, but its person-days block was empty and was discarded.'),
    entry: WC.L('周报已保存，但有一条人天分配格式非法，整块已丢弃。', 'The report was saved, but one person-days entry was malformed; the whole block was discarded.'),
    desc: WC.L('周报已保存，但有一条人天分配缺少工作内容，整块已丢弃。', 'The report was saved, but one person-days entry had no work description; the whole block was discarded.'),
    days: WC.L('周报已保存，但有一条人天分配的天数不在 0–31 之间，整块已丢弃。', 'The report was saved, but a person-days entry was outside 0–31 days; the whole block was discarded.'),
    sum: WC.L('周报已保存，但人天分配合计不在 5 天附近，整块已丢弃。', 'The report was saved, but its person-days allocation did not sum to about 5; the whole block was discarded.'),
  }

  var busy = false
  var busyListeners = []

  function setBusy(v) {
    busy = v
    busyListeners.forEach(function (fn) { fn(v) })
  }

  /**
   * Generation has no implicit model: the work model lives in the host's plugin
   * toolbar, and a blank one stops the run here, before any modal opens or any
   * AI request leaves. Falling back to the app's chat model would spend tokens
   * on a choice the user never made. A failed lookup is an error, not a blank
   * model — it is reported and the run stops either way.
   *
   * @returns {Promise<string|null>} the host's model id, or null to stop
   */
  function requireModel() {
    var request
    try {
      request = AIPA.ai.model()
    } catch (err) {
      request = Promise.reject(err)
    }
    return request.then(function (info) {
      var model = info && info.model != null ? String(info.model) : ''
      if (!model.trim()) {
        AIPA.toast('error', WC.L('请先在插件顶部工具栏选择工作模型', 'Choose a work model in the plugin toolbar first'))
        return null
      }
      return model
    }).catch(function (err) {
      AIPA.toast('error', WC.L('读取工作模型失败：', 'Could not read the work model: ') + WC.errMsg(err))
      return null
    })
  }

  function buildMaterialText(m) {
    var lines = []
    lines.push(WC.L('【完成任务】（', '[Completed tasks] (') + m.completedCount + WC.L(' 项）', ')'))
    lines.push(m.completedTasks.length ? m.completedTasks.map(function (t) { return '- ' + t }).join('\n') : WC.L('无', 'None'))
    lines.push('')
    lines.push(WC.L('【进行中任务】', '[In-progress tasks]'))
    lines.push(m.inProgressTasks.length ? m.inProgressTasks.map(function (t) { return '- ' + t }).join('\n') : WC.L('无', 'None'))
    lines.push('')
    lines.push(WC.L('【逾期任务】', '[Overdue tasks]'))
    lines.push(m.overdueTasks.length ? m.overdueTasks.map(function (t) { return '- ' + t }).join('\n') : WC.L('无', 'None'))
    var sources = m.sourceMaterials.filter(function (s) { return s.items.length > 0 })
    if (sources.length) {
      lines.push('')
      lines.push(WC.L('【工作源记录】', '[Work source records]'))
      sources.forEach(function (s) {
        lines.push('■ ' + s.sourceName + WC.L('（', ' (') + (s.sourceType === 'github' ? WC.L('GitHub 提交', 'GitHub commits') : WC.L('文件变更', 'File changes')) + WC.L('）', ')'))
        lines.push(s.items.map(function (it) { return '- ' + it.title + WC.L('（', ' (') + it.desc + WC.L('）', ')') }).join('\n'))
      })
    }
    return lines.join('\n')
  }

  /** Person-days as prompt material: the quarter total plus one line per entry. */
  function buildPersonDaysText(entries) {
    var total = 0
    entries.forEach(function (e) { total += Number(e.days) || 0 })
    var lines = [WC.L('【人天投入】（合计 ', '[Person-days] (total ') + Math.round(total * 10) / 10 +
      WC.L(' 人天，', ' person-days, ') + entries.length + WC.L(' 条记录）', ' entries)')]
    lines.push(entries.length ? entries.map(function (e) {
      return '- ' + e.weekStart + WC.L('：', ': ') + e.workDesc +
        WC.L('（', ' (') + (Math.round((Number(e.days) || 0) * 10) / 10) + WC.L(' 人天）', ' person-days)')
    }).join('\n') : WC.L('无', 'None'))
    return lines.join('\n')
  }

  /** Work sources that could not be pulled, as one "name: error" string each. */
  function warningsOf(mat) {
    return mat.sourceMaterials.filter(function (s) { return s.error })
      .map(function (s) { return s.sourceName + WC.L('：', ': ') + s.error })
  }

  function toastWarnings(warnings) {
    warnings.forEach(function (w) { AIPA.toast('warning', WC.L('工作源拉取失败，已跳过 — ', 'Some work sources failed and were skipped — ') + w) })
  }

  // A parse failure is not an empty result — each reason says what happened.
  var OKR_FAIL_REASON = {
    empty: WC.L('模型返回了空内容，没有可保存的 OKR。', 'The model returned nothing to save.'),
    no_json: WC.L('模型没有按 JSON 格式回答，下面是它的原文——可以复制后手动整理，或重试。',
      'The model did not answer in JSON. Its raw reply is below — copy it and tidy it by hand, or retry.'),
    bad_shape: WC.L('模型返回的 JSON 结构不符合 OKR 格式，下面是它的原文。',
      'The JSON the model returned does not have the OKR shape. Its raw reply is below.'),
    no_objectives: WC.L('模型返回的 JSON 里没有可用的目标，下面是它的原文。',
      'The JSON contained no usable objective. Its raw reply is below.'),
  }

  /** Merge the month's weekly reports into material for a monthly report. */
  function buildWeeklyMergeMaterial(from, to) {
    var related = store.listReports('weekly')
      .filter(function (r) { return r.periodStart <= to && r.periodEnd >= from })
      .sort(function (a, b) { return a.periodStart.localeCompare(b.periodStart) })
    if (!related.length) return null
    var lines = [WC.L('【本月周报汇总】', '[This month\'s weekly reports]')]
    related.forEach(function (r) {
      lines.push('')
      lines.push(WC.L('■ 周报 ', '■ Weekly report ') + r.periodStart + WC.L(' 至 ', ' to ') + r.periodEnd)
      lines.push(r.content)
    })
    return lines.join('\n')
  }

  function fillTemplate(template, period, material) {
    var t = template && template.trim() ? template : ''
    var hasMaterialSlot = t.indexOf('{{material}}') !== -1
    var out = t.replace(/\{\{\s*period\s*\}\}/g, period).replace(/\{\{\s*material\s*\}\}/g, material)
    // A custom template without the slot still needs the material
    if (!hasMaterialSlot) out += WC.L('\n\n时间周期：', '\n\nPeriod: ') + period + WC.L('\n工作素材：\n', '\nMaterial:\n') + material
    return out
  }

  /**
   * @param {'weekly'|'monthly'} reportType
   * @param {{ existingId?: string, materialOverride?: string }} [opts]
   * @returns {Promise<object|null>} saved report, or null when cancelled/failed
   */
  function generate(reportType, from, to, opts) {
    opts = opts || {}
    return requireModel().then(function (model) {
      if (!model) return null
      if (busy) {
        AIPA.toast('info', WC.L('已有报告正在生成，请稍候', 'A report is already being generated, please wait'))
        return null
      }
      setBusy(true)
      var typeLabel = WC.REPORT_TYPE[reportType]
      var title = typeLabel + ' ' + from + WC.L(' 至 ', ' to ') + to
      var job = null
      var cancelled = false

      var m = WC.modal({
        title: WC.L('<span class="spinner"></span><span>正在生成', '<span class="spinner"></span><span>Generating ') + WC.esc(title) + '</span>',
        sub: opts.existingId ? WC.L('将覆盖原报告内容', 'This will overwrite the existing report') : WC.L('生成完成后自动保存到历史报告', 'Saved to report history when generation finishes'),
        wide: true,
        dismissible: false,
        body: WC.L('<div class="stream-status" data-status><span>正在收集任务素材...</span></div><div class="report-box md" data-content></div>', '<div class="stream-status" data-status><span>Collecting task material...</span></div><div class="report-box md" data-content></div>'),
        foot: WC.L('<button class="btn" data-cancel>取消生成</button>', '<button class="btn" data-cancel>Cancel</button>'),
      })
      var statusEl = m.el.querySelector('[data-status]')
      var contentEl = m.el.querySelector('[data-content]')
      var bodyEl = m.el.querySelector('.modal-body')
      function setStatus(text) { statusEl.innerHTML = '<span>' + WC.esc(text) + '</span>' }

      m.el.querySelector('[data-cancel]').addEventListener('click', function () {
        cancelled = true
        if (job) job.abort()
        else { m.close(); setBusy(false) }
      })

      var pending = null
      function render(text) {
        // Coalesce rapid deltas into one paint per frame; the person-days block
        // is machine markup, so keep it out of the live preview too.
        pending = displayReportText(text)
        requestAnimationFrame(function () {
          if (pending === null) return
          var stick = bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 24
          contentEl.innerHTML = WC.markdown(pending)
          pending = null
          if (stick) bodyEl.scrollTop = bodyEl.scrollHeight
        })
      }

      var materialPromise = opts.materialOverride
        ? Promise.resolve({ text: opts.materialOverride, warnings: [] })
        : store.getMaterial(from, to).then(function (mat) {
          return { text: buildMaterialText(mat), warnings: warningsOf(mat) }
        })

      return materialPromise.then(function (material) {
        if (cancelled) throw new Error(WC.L('已取消生成', 'Generation cancelled'))
        toastWarnings(material.warnings)
        setStatus(WC.L('AI 正在撰写', 'AI is writing') + typeLabel + '...')
        var settings = store.state.settings
        var template = reportType === 'weekly' ? settings.weeklyPrompt : settings.monthlyPrompt
        job = AIPA.ai.generate({
          prompt: fillTemplate(template, from + WC.L(' 至 ', ' to ') + to, material.text),
          instructions: instructionsFor(reportType),
          model: model,
          onDelta: function (text) {
            setStatus(WC.L('AI 正在撰写', 'AI is writing') + typeLabel + '...')
            render(text)
          },
          onStatus: function (msg) { setStatus(WC.L('连接波动，', 'Connection unstable, ') + msg) },
        })
        return job.promise
      }).then(function (text) {
        var content = String(text || '').trim()
        if (!content) throw new Error(WC.L('生成内容为空，请重试', 'Generated content is empty, please retry'))
        var allocation = null
        if (reportType === 'weekly') {
          allocation = extractPersonDays(content)
          content = allocation.content
          if (!content) throw new Error(WC.L('生成内容为空，请重试', 'Generated content is empty, please retry'))
          if (!allocation.ok && allocation.reason !== 'no_block') {
            // Record why the allocation was rejected, then carry on: the report
            // itself is still useful. Never rescale a wrong allocation.
            console.warn('[work-calendar] person-days block discarded:', allocation.reason, allocation.detail || '')
            AIPA.toast('warning', PERSON_DAYS_FAIL_REASON[allocation.reason] ||
              WC.L('人天分配块无效，已丢弃。', 'The person-days block was invalid and has been discarded.'))
          }
        }
        if (opts.existingId) {
          var patch = { content: content }
          // Regenerating replaces both halves; no valid block clears the old one.
          if (reportType === 'weekly') patch.personDays = allocation.ok ? allocation.entries : null
          return store.updateReport(opts.existingId, patch).then(function (r) {
            AIPA.toast('success', typeLabel + WC.L('已重新生成并更新', 'Regenerated and updated'))
            return r
          })
        }
        var dto = { reportType: reportType, title: title, periodStart: from, periodEnd: to, content: content }
        if (reportType === 'weekly' && allocation.ok) dto.personDays = allocation.entries
        return store.createReport(dto)
          .then(function (r) {
            AIPA.toast('success', typeLabel + WC.L('已生成并保存到历史报告', 'Generated and saved to report history'))
            return r
          })
      }).catch(function (err) {
        AIPA.toast(cancelled ? 'info' : 'error', cancelled ? WC.L('已取消生成', 'Generation cancelled') : WC.errMsg(err))
        return null
      }).then(function (result) {
        m.close()
        setBusy(false)
        return result
      })
    })
  }

  function generateWeekly(weekStartKey) {
    return generate('weekly', weekStartKey, D.addDays(weekStartKey, 6))
  }

  function generateMonthly(year, month, existingId) {
    var from = D.monthStart(year, month)
    var to = D.monthEnd(year, month)
    var material = buildWeeklyMergeMaterial(from, to)
    if (!material) {
      AIPA.toast('error', existingId ? WC.L('该周期暂无周报，无法重新生成月报', 'No weekly reports in this period, cannot regenerate the monthly report') : WC.L('本月暂无周报，无法合并生成月报', 'No weekly reports this month, cannot build a monthly report'))
      return Promise.resolve(null)
    }
    return generate('monthly', from, to, { existingId: existingId, materialOverride: material })
  }

  /** Regenerate a report in place (weekly re-pulls material; monthly re-merges weeklies). */
  function regenerate(report) {
    if (report.reportType === 'monthly') {
      var material = buildWeeklyMergeMaterial(report.periodStart, report.periodEnd)
      if (!material) {
        AIPA.toast('error', WC.L('该周期暂无周报，无法重新生成月报', 'No weekly reports in this period, cannot regenerate the monthly report'))
        return Promise.resolve(null)
      }
      return generate('monthly', report.periodStart, report.periodEnd, { existingId: report.id, materialOverride: material })
    }
    return generate('weekly', report.periodStart, report.periodEnd, { existingId: report.id })
  }

  /**
   * 一键拉取: pull every work source bound to tasks active in the period and
   * store the result as lastPull (so it can be reviewed before regenerating).
   * Returns one result per source — `{ id, name, sourceType, ok, items, error? }`
   * — so the view can show exactly what was retrieved. A source that failed
   * still gets a result (with `error`) rather than vanishing.
   */
  function pullSourcesForPeriod(from, to) {
    var ids = []
    var results = []
    try {
      store.tasksInRange(from, to).forEach(function (t) {
        if (t.workSourceId && ids.indexOf(t.workSourceId) === -1) ids.push(t.workSourceId)
      })
    } catch (err) {
      // Nothing ran, so there is no window to open — keep the old toast path.
      AIPA.toast('error', WC.L('拉取失败：', 'Pull failed: ') + WC.errMsg(err))
      return Promise.resolve([])
    }
    var sources = ids.map(store.getSource).filter(Boolean)
    if (!sources.length) {
      AIPA.toast('info', WC.L('该周期内没有绑定工作源的任务，无需拉取', 'No tasks in this period are bound to a work source, nothing to pull'))
      return Promise.resolve([])
    }
    var weekStart = D.weekStart(from)
    return sources.reduce(function (chain, source) {
      return chain.then(function () {
        return store.pullSource(source.id, weekStart).then(function (s) {
          results.push({
            id: source.id,
            name: source.name,
            sourceType: source.sourceType,
            ok: true,
            items: (s.lastPull && s.lastPull.items) || [],
          })
        }).catch(function (err) {
          results.push({
            id: source.id,
            name: source.name,
            sourceType: source.sourceType,
            ok: false,
            items: [],
            error: WC.errMsg(err),
          })
        })
      })
    }, Promise.resolve()).then(function () { return results })
  }

  /**
   * Draft one quarter's OKR from that quarter's material.
   * The raw JSON is never streamed into the modal — it is unreadable while it
   * is half-written; the status line is the only progress shown. A reply that
   * cannot be parsed is kept, not discarded: the user gets the reason and the
   * raw text to copy or retry.
   *
   * @param {string} periodKey   e.g. 2026-Q3
   * @param {{ replace?: boolean }} [opts]
   * @returns {Promise<object|null>} saved set, or null when cancelled/failed
   */
  function generateOkr(periodKey, opts) {
    opts = opts || {}
    return requireModel().then(function (model) {
      if (!model) return null
      if (busy) {
        AIPA.toast('info', WC.L('已有内容正在生成，请稍候', 'Content is already being generated, please wait'))
        return null
      }
      var period = WC.okr.parsePeriodKey(periodKey)
      if (!period) {
        AIPA.toast('error', WC.L('季度参数非法，无法生成 OKR', 'Invalid quarter, cannot generate an OKR'))
        return null
      }
      setBusy(true)
      var job = null
      var cancelled = false
      var keepOpen = false
      // Set once the material is collected, so a retry reuses it instead of
      // re-running the live work-source pulls.
      var materialOverride = opts.materialOverride || null

      var m = WC.modal({
        title: '<span class="spinner"></span><span>' + WC.L('正在生成 OKR', 'Generating OKR') + '</span>' +
          '<span class="okr-quarter">' + WC.esc(period.label) + '</span>',
        sub: opts.replace
          ? WC.L('将覆盖该季度已有的 OKR', 'This will replace the existing OKR for this quarter')
          : WC.L('生成完成后自动保存到该季度', 'Saved to this quarter when generation finishes'),
        wide: true,
        dismissible: false,
        body: WC.L('<div class="stream-status" data-status><span>正在收集该季度的任务、工作源与人天素材...</span></div>',
          '<div class="stream-status" data-status><span>Collecting this quarter\'s tasks, work sources and person-days...</span></div>'),
        foot: WC.L('<button class="btn" data-cancel>取消生成</button>', '<button class="btn" data-cancel>Cancel</button>'),
        onClose: function () { document.removeEventListener('keydown', onEsc) },
      })
      var statusEl = m.el.querySelector('[data-status]')
      function setStatus(text) { statusEl.innerHTML = '<span>' + WC.esc(text) + '</span>' }

      // Coalesce the per-delta character count into one paint per frame.
      var pendingCount = null
      var countFrame = false
      function paintCount() {
        countFrame = false
        if (pendingCount === null) return
        var n = pendingCount
        pendingCount = null
        setStatus(WC.L('AI 正在起草目标与关键结果...', 'AI is drafting objectives and key results...') +
          WC.L('（已接收 ', ' (') + n + WC.L(' 字符）', ' characters)'))
      }
      function queueCount(text) {
        pendingCount = String(text || '').length
        if (countFrame) return
        countFrame = true
        requestAnimationFrame(paintCount)
      }
      function flushCount() { if (pendingCount !== null) paintCount() }

      function cancel() {
        cancelled = true
        if (job) job.abort()
        else { m.close(); setBusy(false) }
      }
      function onEsc(e) {
        if (e.key !== 'Escape') return
        e.preventDefault()
        if (keepOpen) m.close()
        else cancel()
      }
      document.addEventListener('keydown', onEsc)
      m.el.querySelector('[data-cancel]').addEventListener('click', cancel)

      /** Keep the reply on screen with the reason, its raw text, and a way out. */
      function showRaw(parsed) {
        var bodyEl = m.el.querySelector('.modal-body')
        var footEl = m.el.querySelector('.modal-foot')
        bodyEl.innerHTML =
          '<div class="okr-raw"><div class="okr-raw-note">' + WC.icon('info', 14) + '<span>' +
            (OKR_FAIL_REASON[parsed.reason] || OKR_FAIL_REASON.no_json) + '</span></div>' +
          WC.L('<div class="okr-raw-label">模型原文</div>', '<div class="okr-raw-label">Raw reply</div>') +
          '<pre class="okr-raw-pre">' + WC.esc(parsed.raw || WC.L('（空）', '(empty)')) + '</pre></div>'
        footEl.innerHTML =
          '<button class="btn" data-raw="copy">' + WC.icon('copy', 13) + WC.L('复制原文', 'Copy raw') + '</button>' +
          '<button class="btn" data-raw="retry">' + WC.icon('refresh', 13) + WC.L('重试', 'Retry') + '</button>' +
          '<button class="btn btn-primary" data-raw="close">' + WC.L('关闭', 'Close') + '</button>'
        footEl.querySelector('[data-raw="copy"]').addEventListener('click', function () {
          WC.copyText(String(parsed.raw || ''))
        })
        footEl.querySelector('[data-raw="retry"]').addEventListener('click', function () {
          m.close()
          generateOkr(periodKey, { replace: !!opts.replace, materialOverride: materialOverride })
        })
        footEl.querySelector('[data-raw="close"]').addEventListener('click', function () { m.close() })
      }

      var materialPromise = materialOverride
        ? Promise.resolve({ text: materialOverride, warnings: [] })
        : Promise.all([
          store.getMaterial(period.from, period.to),
          store.personDaysInRange(period.from, period.to),
        ]).then(function (out) {
          var mat = out[0]
          var personDays = out[1] || []
          materialOverride = buildMaterialText(mat) + '\n\n' + buildPersonDaysText(personDays)
          return { text: materialOverride, warnings: warningsOf(mat) }
        })

      return materialPromise.then(function (material) {
        if (cancelled) throw new Error(WC.L('已取消生成', 'Generation cancelled'))
        toastWarnings(material.warnings)
        setStatus(WC.L('AI 正在起草目标与关键结果...', 'AI is drafting objectives and key results...'))
        var settings = store.state.settings
        var previousText = WC.okr.buildPreviousText(store.listOkrs(), periodKey)
        job = AIPA.ai.generate({
          prompt: WC.okr.buildPrompt({
            template: settings.okrPrompt,
            periodLabel: period.label,
            periodRange: period.from + WC.L(' 至 ', ' to ') + period.to,
            materialText: material.text,
            reportsText: WC.okr.buildReportsText(store.listReports(), period.from, period.to),
            previousText: previousText,
          }),
          instructions: WC.okr.INSTRUCTIONS,
          model: model,
          onDelta: queueCount,
          onStatus: function (msg) {
            flushCount()
            setStatus(WC.L('连接波动，', 'Connection unstable, ') + msg)
          },
        })
        return job.promise
      }).then(function (text) {
        flushCount()
        var parsed = WC.okr.parseGenerated(text)
        if (!parsed.ok) { showRaw(parsed); keepOpen = true; return null }
        return WC.attempt(function () {
          return store.createOkr({
            periodKey: periodKey,
            objectives: parsed.objectives,
            source: 'ai',
            replace: !!opts.replace,
          })
        }).then(function (set) {
          var krCount = parsed.objectives.reduce(function (n, o) { return n + ((o.keyResults || []).length) }, 0)
          var msg = WC.L('已生成 ', 'Generated ') + parsed.objectives.length + WC.L(' 个目标、', ' objective(s), ') +
            krCount + WC.L(' 条关键结果', ' key result(s)')
          if (parsed.dropped > 0) msg += WC.L('；已忽略 ', '; ignored ') + parsed.dropped + WC.L(' 条不合规的关键结果', ' invalid key result(s)')
          AIPA.toast('success', msg)
          return set
        })
      }).catch(function (err) {
        flushCount()
        AIPA.toast(cancelled ? 'info' : 'error', cancelled ? WC.L('已取消生成', 'Generation cancelled') : WC.errMsg(err))
        return null
      }).then(function (result) {
        if (!keepOpen) m.close()
        setBusy(false)
        return result
      })
    })
  }

  WC.gen = {
    isBusy: function () { return busy },
    onBusy: function (fn) { busyListeners.push(fn) },
    generateWeekly: generateWeekly,
    generateMonthly: generateMonthly,
    generateOkr: generateOkr,
    regenerate: regenerate,
    pullSourcesForPeriod: pullSourcesForPeriod,
    buildMaterialText: buildMaterialText,
    extractPersonDays: extractPersonDays,
    displayReportText: displayReportText,
    instructionsFor: instructionsFor,
  }
})()
