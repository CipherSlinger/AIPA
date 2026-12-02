/**
 * Data layer — ports the original NestJS services (tasks / reports /
 * person-days / work-sources) onto file-backed plugin storage
 * (~/.aipa/plugin-data/aipa-work-calendar/<collection>.json).
 *
 * All mutations validate like the original backend and throw Error with the
 * same user-facing messages.
 */
(function () {
  'use strict'

  var WC = window.WC
  var D = WC.date

  // Collections a v1 export always carried — an old backup must still import
  var REQUIRED_COLLECTIONS = ['tasks', 'reports', 'sources', 'personDays']
  var COLLECTIONS = REQUIRED_COLLECTIONS.concat(['okrs'])
  var SCHEMA_VERSION = 2

  var DEFAULT_WEEKLY_PROMPT = [
    WC.L('你是一位专业的周报撰写助手，擅长将工作素材整理成规范清晰的结构化周报。', 'You are a professional weekly-report assistant who turns work material into a clear, well-structured weekly report.'),
    '',
    WC.L('请基于以下提供的工作素材和时间周期生成一份中文周报：', 'Based on the work material and period below, write a weekly report in English:'),
    '',
    WC.L('时间周期：{{period}}', 'Period: {{period}}'),
    WC.L('工作素材：', 'Material:'),
    '{{material}}',
    '',
    WC.L('生成要求：', 'Requirements:'),
    WC.L('1. 输出格式为标准 Markdown，不使用任何固定章节标题（不要出现「本周工作总结」「任务完成情况」「下周计划」这类通用标题），结构按下面的层级组织：', '1. Output standard Markdown. Do not use any fixed section headings (no "Weekly Summary", "Completed Tasks", "Next Week\'s Plan" or similar). Organise it in this hierarchy:'),
    WC.L('   - 一级标题：一、二、三……（中文数字加顿号），标题必须是工作素材中**任务的标题原文**，按原样使用，不要改写、概括或另起项目名；一个任务就是一个一级标题', '   - Level 1: 1., 2., 3. — each heading must be the **exact title of a task** from the material, used verbatim; do not rewrite, summarise or invent a project name. One task is one level-1 heading'),
    WC.L('   - 二级标题：1.1、1.2、2.1、2.2……（与所属一级标题的序号对应），在同一个任务下按具体实现内容划分项目项', '   - Level 2: 1.1, 1.2, 2.1, 2.2 — numbered under their level-1 task, one per concrete piece of work within that task'),
    WC.L('   - 不设三级标题；二级标题下直接描述完成的工作内容', '   - No level 3. Under a level-2 item, describe the work directly'),
    '',
    WC.L('2. 内容要求：', '2. Content:'),
    WC.L('   - 语言简洁概括，符合企业内部汇报风格；不要展开过多细节', '   - Concise and summarising, in the register of internal reporting; do not expand into detail'),
    WC.L('   - 所有内容严格基于提供的素材撰写，不得虚构或添加素材中不存在的信息', '   - Base everything strictly on the material; do not invent anything that is not in it'),
    WC.L('   - 若工作素材为空，则在周报开头明确说明「本周暂无任务记录」', '   - If the material is empty, state "No task records this week" at the top'),
    WC.L('   - 项目与项目项按工作量从大到小排列，条理清晰', '   - Order projects and their items from most to least work'),
    '',
    WC.L('3. 输出要求：', '3. Output:'),
    WC.L('   - 直接输出周报内容，不需要额外的解释说明', '   - Output only the report, with no extra explanation'),
    '',
    WC.L('4. 人天分配（机器可读块）：在正文最后附加且仅附加一个块，格式严格如下，正文中不要提及它：', '4. Person-days (machine-readable block): end the reply with exactly one block in this exact format, and do not mention it in the prose:'),
    '<!--aipa:person-days',
    '[{"workDesc":"…","days":2},{"workDesc":"…","days":3}]',
    '-->',
    WC.L('   - 每个不同的工作方向一条，不是每个任务一条，也不是每天一条', '   - One entry per distinct stream of work — not per task and not per day'),
    WC.L('   - workDesc 使用与正文相同的语言，用一句话说清楚这段时间做了什么（20–40 字，动词开头，包含具体对象与结果），不要只写名词短语', '   - workDesc is in the same language as the report and is one sentence saying what was actually done in that stream (roughly 10–20 words, starting with a verb, naming the concrete object and the outcome) — not a bare noun phrase'),
    WC.L('   - days 为 0.5 的倍数，所有条目合计必须正好为 5（一个五天工作周）', '   - days is a number in 0.5 steps and all entries must sum to exactly 5 (a five-day week)'),
  ].join('\n')

  var DEFAULT_MONTHLY_PROMPT = [
    WC.L('你是专业的月报撰写助手，需要基于用户提供的工作素材生成结构化的中文月报。', 'You are a professional monthly-report assistant. Write a structured monthly report in English from the work material provided.'),
    '',
    WC.L('当前报告周期：{{period}}', 'Report period: {{period}}'),
    WC.L('工作素材：', 'Material:'),
    '{{material}}',
    '',
    WC.L('生成要求：', 'Requirements:'),
    WC.L('1. 整体使用markdown格式排版，结构清晰', '1. Use Markdown with a clear structure'),
    WC.L('2. 必须包含以下四个核心章节：', '2. Include these four sections:'),
    WC.L('   - 「本月工作总结」：对本月工作的整体概述', '   - "Summary of This Month": an overview of the month'),
    WC.L('   - 「重点任务完成情况」：分点说明各项任务的进度、成果', '   - "Key Tasks": progress and results of each task, as bullet points'),
    WC.L('   - 「问题与改进」：梳理工作中遇到的问题及对应的改进措施', '   - "Issues & Improvements": problems encountered and how to address them'),
    WC.L('   - 「下月工作计划」：明确下月的工作目标和重点任务安排', '   - "Next Month\'s Plan": goals and key tasks for next month'),
    WC.L('3. 语言简洁专业，符合职场正式报告风格', '3. Concise, professional, formal report style'),
    WC.L('4. 所有内容必须严格基于提供的素材撰写，不得编造素材中没有的信息', '4. Base everything strictly on the material; do not invent anything'),
    WC.L('5. 如果工作素材为空，请直接输出「本月暂无任务记录」', '5. If the material is empty, output only "No task records this month"'),
    WC.L('6. 直接输出月报内容，无需额外前缀或后缀说明', '6. Output only the report, with no extra preface or closing'),
  ].join('\n')

  var DEFAULT_SETTINGS = {
    model: '',
    weeklyPrompt: DEFAULT_WEEKLY_PROMPT,
    monthlyPrompt: DEFAULT_MONTHLY_PROMPT,
    okrPrompt: WC.okr.DEFAULT_PROMPT,
  }

  var state = { tasks: [], reports: [], sources: [], personDays: [], okrs: [], settings: Object.assign({}, DEFAULT_SETTINGS) }
  var listeners = []

  function nowIso() { return new Date().toISOString() }
  function emit() { listeners.forEach(function (fn) { try { fn() } catch (e) { console.error(e) } }) }
  function fail(msg) { throw new Error(msg) }

  function persist(name) {
    return AIPA.data.set(name, state[name]).then(emit)
  }

  function spanOf(task) {
    var start = task.startDate || task.dueDate
    var end = task.dueDate || task.startDate
    return start && end ? { start: start, end: end } : null
  }
  function spanIntersects(task, from, to) {
    var s = spanOf(task)
    return !!s && s.start <= to && s.end >= from
  }
  /** Active in [from, to]: a span intersects it, or an undated task was created in it. */
  function taskInPeriod(task, from, to) {
    if (spanOf(task)) return spanIntersects(task, from, to)
    var created = D.toKey(new Date(task.createdAt))
    return created >= from && created <= to
  }

  function assertMonday(weekStart) {
    if (!D.isDateKey(weekStart)) fail(WC.L('weekStart 参数非法，格式应为 YYYY-MM-DD', 'Invalid weekStart, expected YYYY-MM-DD'))
    if (D.weekStart(weekStart) !== weekStart) fail(WC.L('weekStart 必须是周一', 'weekStart must be a Monday'))
  }

  function normalizeRepo(raw) {
    var value = String(raw || '').trim()
    var patterns = [
      /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/.*)?$/,
      /^git:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/,
      /^git@github\.com:([\w.-]+\/[\w.-]+?)(?:\.git)?$/,
      /^github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/,
    ]
    for (var i = 0; i < patterns.length; i++) {
      var m = value.match(patterns[i])
      if (m) return m[1]
    }
    return value
  }

  // ── OKR helpers ───────────────────────────────────────
  var LIMITS = WC.okr.LIMITS

  function plain(v) { return v == null ? '' : String(v) }

  /**
   * Copy the shape we store. Unknown fields are not persisted, but the edit UI
   * keys objectives and key results by `id`, so a caller-supplied id survives.
   */
  function callerId(v) { return typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : '' }

  function cloneObjectives(list) {
    var rows = Array.isArray(list) ? list : []
    return rows.map(function (o) {
      var krs = o && Array.isArray(o.keyResults) ? o.keyResults : []
      var objective = {
        title: o && typeof o.title === 'string' ? o.title : '',
        keyResults: krs.map(function (kr) {
          var keyResult = {
            title: kr && typeof kr.title === 'string' ? kr.title : '',
            target: kr && kr.target != null ? plain(kr.target) : '',
            percent: kr && kr.percent !== undefined ? kr.percent : null,
          }
          var krId = callerId(kr && kr.id)
          if (krId) keyResult.id = krId
          return keyResult
        }),
      }
      var oId = callerId(o && o.id)
      if (oId) objective.id = oId
      return objective
    })
  }

  var store = {
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    state: state,
    subscribe: function (fn) {
      listeners.push(fn)
      return function () { listeners = listeners.filter(function (l) { return l !== fn }) }
    },
    spanOf: spanOf,
    spanIntersects: spanIntersects,
    normalizeRepo: normalizeRepo,

    load: function () {
      var keys = COLLECTIONS.concat(['settings'])
      return Promise.all(keys.map(function (k) { return AIPA.data.get(k) })).then(function (values) {
        COLLECTIONS.forEach(function (k, i) { state[k] = Array.isArray(values[i]) ? values[i] : [] })
        state.settings = Object.assign({}, DEFAULT_SETTINGS, values[keys.length - 1] || {})
      })
    },

    // ── Tasks ─────────────────────────────────────────
    getTask: function (id) { return state.tasks.find(function (t) { return t.id === id }) || null },

    tasksInRange: function (from, to) {
      return state.tasks.filter(function (t) { return spanIntersects(t, from, to) })
    },

    /** Tasks active in the period — the same set getMaterial reports on. */
    tasksInPeriod: function (from, to) {
      return state.tasks.filter(function (t) { return taskInPeriod(t, from, to) })
    },

    listTasks: function (params) {
      params = params || {}
      var kw = (params.keyword || '').trim().toLowerCase()
      var items = state.tasks.filter(function (t) {
        if (params.status && t.status !== params.status) return false
        if (params.priority && t.priority !== params.priority) return false
        if (kw && t.title.toLowerCase().indexOf(kw) === -1) return false
        return true
      })
      items.sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt) })
      return items
    },

    taskStats: function () {
      var today = D.todayKey()
      var s = { total: 0, todo: 0, inProgress: 0, done: 0, dueToday: 0, overdue: 0 }
      state.tasks.forEach(function (t) {
        s.total++
        if (t.status === 'todo') s.todo++
        else if (t.status === 'in_progress') s.inProgress++
        else if (t.status === 'done') s.done++
        if (t.dueDate === today) s.dueToday++
        if (t.dueDate && t.dueDate < today && t.status !== 'done') s.overdue++
      })
      return s
    },

    _validateTask: function (t) {
      if (!t.title || !t.title.trim()) fail(WC.L('标题不能为空', 'Title is required'))
      if (t.title.length > 200) fail(WC.L('标题不能超过 200 个字符', 'Title must be at most 200 characters'))
      if ((t.description || '').length > 2000) fail(WC.L('描述不能超过 2000 个字符', 'Description must be at most 2000 characters'))
      if (!WC.STATUS[t.status]) fail(WC.L('状态非法', 'Invalid status'))
      if (!WC.PRIORITY[t.priority]) fail(WC.L('优先级非法', 'Invalid priority'))
      if (t.startDate && !D.isDateKey(t.startDate)) fail(WC.L('开始日期格式非法', 'Invalid start date'))
      if (t.dueDate && !D.isDateKey(t.dueDate)) fail(WC.L('截止日期格式非法', 'Invalid due date'))
      if (t.startDate && t.dueDate && t.startDate > t.dueDate) fail(WC.L('开始日期不能晚于截止日期', 'Start date cannot be after the due date'))
      if (t.workSourceId && !store.getSource(t.workSourceId)) fail(WC.L('绑定的工作源不存在', 'The bound work source does not exist'))
    },

    createTask: function (dto) {
      var now = nowIso()
      var task = {
        id: WC.uid(),
        title: String(dto.title || '').trim(),
        description: dto.description || '',
        status: dto.status || 'todo',
        priority: dto.priority || 'medium',
        startDate: dto.startDate || null,
        dueDate: dto.dueDate || null,
        workSourceId: dto.workSourceId || null,
        createdAt: now,
        updatedAt: now,
      }
      store._validateTask(task)
      state.tasks.push(task)
      return persist('tasks').then(function () { return task })
    },

    updateTask: function (id, patch) {
      var current = store.getTask(id)
      if (!current) return Promise.reject(new Error(WC.L('任务不存在', 'Task not found')))
      var next = Object.assign({}, current, patch, { updatedAt: nowIso() })
      if (patch.title !== undefined) next.title = String(patch.title).trim()
      if (patch.workSourceId !== undefined) next.workSourceId = patch.workSourceId || null
      store._validateTask(next)
      Object.assign(current, next)
      return persist('tasks').then(function () { return current })
    },

    removeTask: function (id) {
      var before = state.tasks.length
      state.tasks = state.tasks.filter(function (t) { return t.id !== id })
      if (state.tasks.length === before) return Promise.reject(new Error(WC.L('任务不存在', 'Task not found')))
      return persist('tasks')
    },

    // ── Reports ───────────────────────────────────────
    listReports: function (type) {
      var items = state.reports.filter(function (r) { return !type || r.reportType === type })
      items.sort(function (a, b) {
        if (a.periodStart !== b.periodStart) return b.periodStart.localeCompare(a.periodStart)
        return b.createdAt.localeCompare(a.createdAt)
      })
      return items
    },
    getReport: function (id) { return state.reports.find(function (r) { return r.id === id }) || null },

    /** Weekly report whose period intersects the given week (calendar badge rule). */
    findWeeklyReport: function (from, to) {
      return store.listReports('weekly').find(function (r) { return r.periodStart <= to && r.periodEnd >= from }) || null
    },
    findMonthlyReport: function (monthKey) {
      return store.listReports('monthly').find(function (r) { return r.periodStart.indexOf(monthKey) === 0 }) || null
    },

    createReport: function (dto) {
      if (!dto.title || !dto.content || !WC.REPORT_TYPE[dto.reportType]) fail(WC.L('缺少必填字段或 reportType 非法', 'Missing required fields or invalid reportType'))
      if (!D.isDateKey(dto.periodStart) || !D.isDateKey(dto.periodEnd)) fail(WC.L('报告周期格式非法', 'Invalid report period'))
      var report = {
        id: WC.uid(),
        reportType: dto.reportType,
        title: dto.title,
        periodStart: dto.periodStart,
        periodEnd: dto.periodEnd,
        content: dto.content,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      // The allocation travels with the report it was summarised from.
      if (report.reportType === 'weekly' && dto.personDays != null) {
        report.personDays = store.validatePersonDays(dto.personDays)
      }
      state.reports.push(report)
      return persist('reports').then(function () { return report })
    },

    updateReport: function (id, patch) {
      var report = store.getReport(id)
      if (!report) return Promise.reject(new Error(WC.L('报告不存在', 'Report not found')))
      if (patch.title !== undefined && !String(patch.title).trim()) fail(WC.L('title 不能为空', 'title is required'))
      if (patch.content !== undefined && !String(patch.content).trim()) fail(WC.L('content 不能为空', 'content is required'))
      if (patch.title !== undefined) report.title = patch.title
      if (patch.content !== undefined) report.content = patch.content
      // `null` clears it (a regeneration without a valid block); an array replaces it.
      if (patch.personDays !== undefined && report.reportType === 'weekly') {
        if (patch.personDays === null || (Array.isArray(patch.personDays) && !patch.personDays.length)) {
          delete report.personDays
        } else {
          report.personDays = store.validatePersonDays(patch.personDays)
        }
      }
      report.updatedAt = nowIso()
      return persist('reports').then(function () { return report })
    },

    removeReport: function (id) {
      var before = state.reports.length
      state.reports = state.reports.filter(function (r) { return r.id !== id })
      if (state.reports.length === before) return Promise.reject(new Error(WC.L('报告不存在', 'Report not found')))
      return persist('reports')
    },

    // ── Work sources ──────────────────────────────────
    listSources: function () {
      return state.sources.slice().sort(function (a, b) { return a.createdAt.localeCompare(b.createdAt) })
    },
    getSource: function (id) { return state.sources.find(function (s) { return s.id === id }) || null },

    createSource: function (dto) {
      var name = String(dto.name || '').trim()
      if (!name || name.length > 100) fail(WC.L('工作源名称不能为空且不超过 100 字', 'Work source name is required (max 100 characters)'))
      if (dto.sourceType !== 'github' && dto.sourceType !== 'folder') fail(WC.L('sourceType 仅支持 github 或 folder', 'sourceType must be github or folder'))
      var config = Object.assign({}, dto.config || {})
      if (dto.sourceType === 'github') {
        config.repo = normalizeRepo(config.repo)
        if (!/^[\w.-]+\/[\w.-]+$/.test(config.repo)) fail(WC.L('GitHub 仓库格式应为 owner/repo，如 CipherSlinger/AIPA', 'GitHub repo must be owner/repo, e.g. CipherSlinger/AIPA'))
        config.branch = String(config.branch || '').trim() || 'main'
        config.author = String(config.author || '').trim()
        config.token = String(config.token || '').trim()
      } else {
        config.folderPath = String(config.folderPath || '').trim()
        if (!config.folderPath) fail(WC.L('请选择本地文件夹', 'Please choose a local folder'))
        config.filter = String(config.filter || '').trim() || '*'
      }
      var source = { id: WC.uid(), name: name, sourceType: dto.sourceType, config: config, lastPull: null, createdAt: nowIso() }
      state.sources.push(source)
      return persist('sources').then(function () { return source })
    },

    /** Deleting a source also unbinds it from tasks (the original left dangling ids). */
    removeSource: function (id) {
      var before = state.sources.length
      state.sources = state.sources.filter(function (s) { return s.id !== id })
      if (state.sources.length === before) return Promise.reject(new Error(WC.L('工作源不存在', 'Work source not found')))
      var touched = false
      state.tasks.forEach(function (t) {
        if (t.workSourceId === id) { t.workSourceId = null; touched = true }
      })
      return Promise.all([persist('sources'), touched ? persist('tasks') : null])
    },

    /** Fetch items for a source over [from, to] without saving. */
    fetchSourceItems: function (source, from, to) {
      if (source.sourceType === 'github') {
        return AIPA.invoke('github.commits', {
          repo: source.config.repo, branch: source.config.branch, author: source.config.author,
          token: source.config.token, since: from, until: to,
        })
      }
      return AIPA.invoke('fs.scanFolder', {
        folderPath: source.config.folderPath, filter: source.config.filter, since: from, until: to,
      })
    },

    /** Pull one week of a source and store it as lastPull. */
    pullSource: function (id, weekStart) {
      assertMonday(weekStart)
      var source = store.getSource(id)
      if (!source) return Promise.reject(new Error(WC.L('工作源不存在', 'Work source not found')))
      var weekEnd = D.addDays(weekStart, 6)
      return store.fetchSourceItems(source, weekStart, weekEnd).then(function (items) {
        source.lastPull = { pulledAt: nowIso(), weekStart: weekStart, weekEnd: weekEnd, itemCount: items.length, items: items }
        return persist('sources').then(function () { return source })
      })
    },

    // ── Report material ───────────────────────────────
    /**
     * Tasks active in the period (span intersects, or undated and created in
     * it) plus items from their bound work sources. Sources are fetched live;
     * if that fails, a matching lastPull is used and the error is recorded.
     */
    getMaterial: function (from, to) {
      if (!D.isDateKey(from) || !D.isDateKey(to)) return Promise.reject(new Error(WC.L('周期格式非法', 'Invalid period')))
      if (from > to) return Promise.reject(new Error(WC.L('start 不能晚于 end', 'start cannot be after end')))
      var today = D.todayKey()
      var rows = store.tasksInPeriod(from, to)
      var material = {
        periodStart: from, periodEnd: to, totalCount: rows.length,
        completedTasks: [], inProgressTasks: [], overdueTasks: [], sourceMaterials: [],
      }
      rows.forEach(function (t) {
        var label = t.title + WC.L('（优先级：', ' (priority: ') + WC.PRIORITY[t.priority] + WC.L('）', ')') +
          (t.description && t.description.trim() ? WC.L('：', ': ') + t.description.trim().slice(0, 200) : '')
        if (t.status === 'done') material.completedTasks.push(label)
        else if (t.dueDate && t.dueDate < today) material.overdueTasks.push(label)
        else material.inProgressTasks.push(label + WC.L('（', ' (') + WC.STATUS[t.status] + WC.L('）', ')'))
      })
      material.completedCount = material.completedTasks.length

      var sourceIds = []
      rows.forEach(function (t) { if (t.workSourceId && sourceIds.indexOf(t.workSourceId) === -1) sourceIds.push(t.workSourceId) })
      var sources = sourceIds.map(store.getSource).filter(Boolean)
      return Promise.all(sources.map(function (source) {
        var m = { sourceId: source.id, sourceName: source.name, sourceType: source.sourceType, items: [] }
        return store.fetchSourceItems(source, from, to).then(function (items) {
          m.items = items
          return m
        }).catch(function (err) {
          m.error = WC.errMsg(err)
          var lp = source.lastPull
          if (lp && lp.weekStart >= from && lp.weekStart <= to) m.items = lp.items || []
          return m
        })
      })).then(function (list) {
        material.sourceMaterials = list
        return material
      })
    },

    // ── Person days ───────────────────────────────────
    listPersonDays: function (weekStart) {
      assertMonday(weekStart)
      return state.personDays
        .filter(function (p) { return p.weekStart === weekStart })
        .sort(function (a, b) { return a.createdAt.localeCompare(b.createdAt) })
    },

    /**
     * Month view: a week is apportioned by the workdays that actually fall in
     * the month. An entry carries days for one week, spread evenly across its
     * Monday–Friday workdays (5). A week wholly inside the month contributes
     * all of `days`; a straddling week contributes `days × inMonthWorkdays / 5`.
     * Entries whose `days` exceed 5 are spread over the same five workdays —
     * a person-day entry is a week's worth of work however it is recorded, so
     * the formula is not clamped. Contributions are summed unrounded; callers
     * format to one decimal for display.
     */
    monthlyPersonDays: function (year, month) {
      var from = D.monthStart(year, month)
      var to = D.monthEnd(year, month)
      // Keep any week whose Monday–Sunday span overlaps the month; weeks with
      // no workday inside it are dropped below.
      var rows = state.personDays
        .filter(function (p) { return p.weekStart <= to && D.addDays(p.weekStart, 6) >= from })
        .sort(function (a, b) { return a.weekStart.localeCompare(b.weekStart) || a.createdAt.localeCompare(b.createdAt) })
      var groups = []
      var total = 0
      rows.forEach(function (p) {
        var inMonth = 0
        for (var i = 0; i < 5; i++) {
          var key = D.addDays(p.weekStart, i)
          if (key >= from && key <= to) inMonth++
        }
        if (!inMonth) return // weekend-only overlap — nothing of this week is in the month
        var contribution = p.days * inMonth / 5
        var g = groups[groups.length - 1]
        if (!g || g.weekStart !== p.weekStart) {
          var weekEnd = D.addDays(p.weekStart, 6)
          // Keep the familiar day-only end for a same-month week; a week that
          // crosses a month boundary needs the end month, or the range reads
          // backwards (12.29-04).
          var endLabel = weekEnd.slice(5, 7) === p.weekStart.slice(5, 7)
            ? weekEnd.slice(8)
            : D.fmtDot(weekEnd)
          g = {
            weekStart: p.weekStart,
            label: D.fmtDot(p.weekStart) + '-' + endLabel,
            partial: inMonth < 5,
            workdaysInMonth: inMonth,
            total: 0,
            items: [],
          }
          if (g.partial) g.label += WC.L(' · ' + inMonth + '/5 天', ' · ' + inMonth + '/5 d')
          groups.push(g)
        }
        g.items.push(Object.assign({}, p, { contribution: contribution }))
        g.total += contribution
        total += contribution
      })
      return { total: total, weeks: groups }
    },

    _validateDays: function (days) {
      if (!(days > 0) || days > 31) fail(WC.L('投入天数必须大于 0 且不超过 31', 'Days must be greater than 0 and at most 31'))
    },

    /**
     * Strict check for a report's machine-readable allocation. Used both when
     * extracting the block from a model reply and when persisting it, so an
     * allocation that does not add up can never reach a report. Returns a code
     * (not a message) so the caller can stay language-neutral.
     *
     * @returns {{ ok: true, entries: Array<{workDesc:string,days:number}>, sum: number }
     *          | { ok: false, reason: string, index?: number, sum?: number }}
     */
    checkPersonDays: function (list) {
      if (!Array.isArray(list)) return { ok: false, reason: 'not_array' }
      if (!list.length) return { ok: false, reason: 'empty' }
      var entries = []
      var sum = 0
      for (var i = 0; i < list.length; i++) {
        var row = list[i]
        if (!row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, reason: 'entry', index: i }
        var desc = String(row.workDesc == null ? '' : row.workDesc).trim()
        if (!desc) return { ok: false, reason: 'desc', index: i }
        var days = Number(row.days)
        if (!isFinite(days) || days <= 0 || days > 31) return { ok: false, reason: 'days', index: i }
        entries.push({ workDesc: desc, days: days })
        sum += days
      }
      if (Math.abs(sum - 5) > 0.5 + 1e-9) return { ok: false, reason: 'sum', sum: Math.round(sum * 10) / 10 }
      return { ok: true, entries: entries, sum: Math.round(sum * 10) / 10 }
    },

    /** Same check, throwing a user-facing message on failure. */
    validatePersonDays: function (list) {
      var check = store.checkPersonDays(list)
      if (check.ok) return check.entries
      var reason = check.reason
      if (reason === 'not_array') fail(WC.L('人天分配必须是数组', 'The person-days allocation must be an array'))
      if (reason === 'empty') fail(WC.L('人天分配不能为空', 'The person-days allocation is empty'))
      if (reason === 'entry') fail(WC.L('第 ' + ((check.index || 0) + 1) + ' 条人天分配格式非法', 'Person-days entry ' + ((check.index || 0) + 1) + ' is malformed'))
      if (reason === 'desc') fail(WC.L('人天分配的工作内容不能为空', 'A person-days entry needs a work description'))
      if (reason === 'days') fail(WC.L('人天分配的 days 必须大于 0 且不超过 31', 'Person-days days must be greater than 0 and at most 31'))
      fail(WC.L('人天分配合计应接近 5 天', 'Person-days entries must sum to about 5'))
    },

    createPersonDay: function (dto) {
      assertMonday(dto.weekStart)
      var desc = String(dto.workDesc || '').trim()
      if (!desc) fail(WC.L('工作内容不能为空', 'Work description is required'))
      var days = Number(dto.days)
      store._validateDays(days)
      var item = { id: WC.uid(), weekStart: dto.weekStart, workDesc: desc, days: days, category: dto.category || null, createdAt: nowIso() }
      state.personDays.push(item)
      return persist('personDays').then(function () { return item })
    },

    updatePersonDay: function (id, patch) {
      var item = state.personDays.find(function (p) { return p.id === id })
      if (!item) return Promise.reject(new Error(WC.L('人天记录不存在', 'Person-day entry not found')))
      if (patch.workDesc !== undefined) {
        if (!String(patch.workDesc).trim()) fail(WC.L('工作内容不能为空', 'Work description is required'))
        item.workDesc = String(patch.workDesc).trim()
      }
      if (patch.days !== undefined) {
        store._validateDays(Number(patch.days))
        item.days = Number(patch.days)
      }
      return persist('personDays').then(function () { return item })
    },

    removePersonDay: function (id) {
      var before = state.personDays.length
      state.personDays = state.personDays.filter(function (p) { return p.id !== id })
      if (state.personDays.length === before) return Promise.reject(new Error(WC.L('人天记录不存在', 'Person-day entry not found')))
      return persist('personDays')
    },

    /**
     * Remove many person-day rows in one operation (one persist, one repaint
     * trigger). Unknown ids are ignored; the promise resolves with how many
     * rows were actually removed. Throws on a malformed list, and rejects when
     * none of the ids exist — the same failure the single-row path reports.
     */
    removePersonDays: function (ids) {
      if (!Array.isArray(ids)) fail(WC.L('要删除的人天记录列表必须是数组', 'The list of person-day ids must be an array'))
      if (!ids.length) fail(WC.L('请至少选择一条人天记录', 'Choose at least one person-day entry'))
      var wanted = {}
      ids.forEach(function (id) {
        if (typeof id !== 'string' || !id) fail(WC.L('人天记录 ID 非法', 'Invalid person-day id'))
        wanted[id] = true
      })
      var removed = 0
      state.personDays = state.personDays.filter(function (p) {
        if (!wanted[p.id]) return true
        delete wanted[p.id]
        removed++
        return false
      })
      if (!removed) return Promise.reject(new Error(WC.L('人天记录不存在', 'Person-day entry not found')))
      return persist('personDays').then(function () { return removed })
    },

    /**
     * Where this week's allocation would come from:
     *   report — the week's weekly report has a validated `personDays`
     *   tasks  — no weekly report exists, so the old even task split applies
     *   null   — neither is available (or entries already exist); `reason` says why
     */
    personDaySource: function (weekStart) {
      assertMonday(weekStart)
      var weekEnd = D.addDays(weekStart, 6)
      if (store.listPersonDays(weekStart).length > 0) {
        return {
          source: null,
          reason: WC.L('该周已有人天记录，请先删除后重新生成', 'This week already has person-day entries; delete them before regenerating'),
        }
      }
      var report = store.findWeeklyReport(weekStart, weekEnd)
      if (report) {
        if (store.checkPersonDays(report.personDays).ok) return { source: 'report', report: report, reason: null }
        // A report written before the allocation existed carries none. Blocking
        // the week until it is regenerated would leave someone with an older
        // report unable to fill in their person-days at all, so the task split
        // stays available and the view says why it is being used.
        var olderTasks = state.tasks.filter(function (t) { return spanIntersects(t, weekStart, weekEnd) })
        if (olderTasks.length) {
          return {
            source: 'tasks',
            report: report,
            reason: WC.L('本周周报没有有效的人天分配，已改用任务均摊；重新生成周报可获得按报告总结的分配', 'This report has no valid person-days allocation, so the task split will be used; regenerate the report to get an allocation summed from it'),
          }
        }
        return {
          source: null,
          reason: WC.L('本周周报没有有效的人天分配，请重新生成周报', 'This week\'s report has no valid person-days allocation; regenerate the report'),
        }
      }
      var tasks = state.tasks.filter(function (t) { return spanIntersects(t, weekStart, weekEnd) })
      if (tasks.length) return { source: 'tasks', report: null, reason: null }
      return {
        source: null,
        reason: WC.L('本周没有周报，也没有可分配的任务', 'There is no weekly report for this week and no tasks to allocate'),
      }
    },

    /**
     * Write the week's person-days from the report's allocation
     * (`from: 'report'`, the default) or, for weeks with no report, from the
     * old even split over tasks (`from: 'tasks'`).
     */
    autoGeneratePersonDays: function (weekStart, opts) {
      assertMonday(weekStart)
      opts = opts || {}
      var from = opts.from == null ? 'report' : opts.from
      if (from !== 'report' && from !== 'tasks') fail(WC.L("from 仅支持 'report' 或 'tasks'", "from must be 'report' or 'tasks'"))
      if (store.listPersonDays(weekStart).length > 0) fail(WC.L('该周已有人天记录，请先删除后重新生成', 'This week already has person-day entries; delete them before regenerating'))
      var weekEnd = D.addDays(weekStart, 6)
      var entries
      if (from === 'report') {
        var report = store.findWeeklyReport(weekStart, weekEnd)
        if (!report) fail(WC.L('本周暂无周报，无法从周报生成人天；请先生成周报，或改用任务均摊', 'No weekly report for this week, so there is no allocation to apply; generate the report first, or use the task split'))
        var check = store.checkPersonDays(report.personDays)
        if (!check.ok) fail(WC.L('该周报没有有效的人天分配，请重新生成周报后再试', 'This report has no valid person-days allocation; regenerate it and try again'))
        entries = check.entries
      } else {
        var tasks = state.tasks
          .filter(function (t) { return spanIntersects(t, weekStart, weekEnd) })
          .sort(function (a, b) { return a.createdAt.localeCompare(b.createdAt) })
        if (!tasks.length) fail(WC.L('本周暂无任务，无法自动生成人天', 'No tasks this week, cannot auto-generate person-days'))
        var perTask = Math.max(0.5, Math.round((5 / tasks.length) * 2) / 2)
        entries = tasks.map(function (t) {
          // A person-day line has to read as a sentence when it is pasted into
          // a report, so the task's own description carries it. Without one,
          // say what was done to the task rather than restating its name.
          var desc = t.description && t.description.trim()
            ? t.description.trim().slice(0, 120)
            : WC.L('推进「', 'Worked on "') + t.title + WC.L('」', '"')
          return {
            workDesc: desc,
            days: perTask,
          }
        })
      }
      var created = entries.map(function (e) {
        return { id: WC.uid(), weekStart: weekStart, workDesc: e.workDesc, days: e.days, category: null, createdAt: nowIso() }
      })
      state.personDays = state.personDays.concat(created)
      return persist('personDays').then(function () { return created })
    },

    // ── OKRs ──────────────────────────────────────────
    listOkrs: function () {
      var items = state.okrs.slice()
      items.sort(function (a, b) {
        if (a.periodKey !== b.periodKey) return b.periodKey.localeCompare(a.periodKey)
        return b.createdAt.localeCompare(a.createdAt)
      })
      return items
    },

    getOkr: function (id) { return state.okrs.find(function (o) { return o.id === id }) || null },

    findOkrByPeriod: function (periodKey) {
      var period = WC.okr.parsePeriodKey(periodKey)
      var key = period ? period.key : plain(periodKey)
      return state.okrs.find(function (o) { return o.periodKey === key }) || null
    },

    /**
     * One set per quarter. A second create for the same period is refused
     * unless the caller passes `replace: true`, which rewrites that set in
     * place (same id and createdAt) instead of stacking a duplicate.
     */
    createOkr: function (dto) {
      dto = dto || {}
      var period = WC.okr.parsePeriodKey(dto.periodKey)
      if (!period) fail(WC.L('OKR 周期格式应为 YYYY-QN，如 2026-Q4', 'OKR period must be YYYY-QN, e.g. 2026-Q4'))
      var source = dto.source == null || dto.source === '' ? 'manual' : dto.source
      if (source !== 'ai' && source !== 'manual') fail(WC.L('source 仅支持 ai 或 manual', 'source must be ai or manual'))
      var existing = store.findOkrByPeriod(period.key)
      if (existing && dto.replace !== true) {
        fail(WC.L('该季度已有 OKR，如需重写请确认覆盖', 'This quarter already has an OKR; confirm the overwrite to regenerate'))
      }
      var now = nowIso()
      var base = existing || { id: WC.uid(), createdAt: now }
      var record = Object.assign({}, base, {
        periodKey: period.key,
        title: plain(dto.title).trim() || period.label + ' OKR',
        objectives: cloneObjectives(dto.objectives),
        source: source,
        updatedAt: now,
      })
      store._validateOkr(record)
      if (existing) Object.assign(existing, record)
      else state.okrs.push(record)
      return persist('okrs').then(function () { return existing || record })
    },

    updateOkr: function (id, patch) {
      var current = store.getOkr(id)
      if (!current) return Promise.reject(new Error(WC.L('OKR 不存在', 'OKR not found')))
      patch = patch || {}
      var next = Object.assign({}, current)
      if (patch.title !== undefined) next.title = plain(patch.title).trim()
      if (patch.objectives !== undefined) next.objectives = cloneObjectives(patch.objectives)
      next.updatedAt = nowIso()
      store._validateOkr(next)
      Object.assign(current, next)
      return persist('okrs').then(function () { return current })
    },

    removeOkr: function (id) {
      var before = state.okrs.length
      state.okrs = state.okrs.filter(function (o) { return o.id !== id })
      if (state.okrs.length === before) return Promise.reject(new Error(WC.L('OKR 不存在', 'OKR not found')))
      return persist('okrs')
    },

    /** Person-day rows whose week starts inside [from, to] (both ends inclusive). */
    personDaysInRange: function (from, to) {
      if (!D.isDateKey(from) || !D.isDateKey(to)) fail(WC.L('周期格式非法', 'Invalid period'))
      if (from > to) fail(WC.L('start 不能晚于 end', 'start cannot be after end'))
      return state.personDays
        .filter(function (p) { return p.weekStart >= from && p.weekStart <= to })
        .sort(function (a, b) { return a.weekStart.localeCompare(b.weekStart) || a.createdAt.localeCompare(b.createdAt) })
    },

    _validateOkr: function (set) {
      if (!set || typeof set !== 'object') fail(WC.L('OKR 数据格式非法', 'Malformed OKR data'))
      var title = plain(set.title).trim()
      if (!title) fail(WC.L('OKR 标题不能为空', 'OKR title is required'))
      if (title.length > LIMITS.title) fail(WC.L('OKR 标题不能超过 300 个字符', 'OKR title must be at most 300 characters'))
      if (!WC.okr.parsePeriodKey(set.periodKey)) fail(WC.L('OKR 周期格式应为 YYYY-QN，如 2026-Q4', 'OKR period must be YYYY-QN, e.g. 2026-Q4'))
      var objectives = set.objectives
      if (!Array.isArray(objectives) || !objectives.length) fail(WC.L('OKR 至少需要一个目标', 'An OKR needs at least one objective'))
      if (objectives.length > LIMITS.objectives) fail(WC.L('一个 OKR 最多 8 个目标', 'At most 8 objectives per OKR'))
      objectives.forEach(function (o, i) {
        var n = i + 1
        if (!o || typeof o !== 'object' || Array.isArray(o)) fail(WC.L('第 ' + n + ' 个目标格式非法', 'Objective ' + n + ' is malformed'))
        var oTitle = plain(o.title).trim()
        if (!oTitle) fail(WC.L('第 ' + n + ' 个目标的标题不能为空', 'Objective ' + n + ' needs a title'))
        if (oTitle.length > LIMITS.title) fail(WC.L('目标标题不能超过 300 个字符', 'Objective titles must be at most 300 characters'))
        if (!Array.isArray(o.keyResults)) fail(WC.L('第 ' + n + ' 个目标缺少关键结果列表', 'Objective ' + n + ' is missing its key-result list'))
        if (o.keyResults.length > LIMITS.keyResults) fail(WC.L('每个目标最多 8 个关键结果', 'At most 8 key results per objective'))
        o.keyResults.forEach(function (kr, j) {
          var m = j + 1
          if (!kr || typeof kr !== 'object' || Array.isArray(kr)) fail(WC.L('第 ' + n + ' 个目标的第 ' + m + ' 个关键结果格式非法', 'Key result ' + m + ' of objective ' + n + ' is malformed'))
          var krTitle = plain(kr.title).trim()
          if (!krTitle) fail(WC.L('关键结果标题不能为空', 'Key-result titles are required'))
          if (krTitle.length > LIMITS.title) fail(WC.L('关键结果标题不能超过 300 个字符', 'Key-result titles must be at most 300 characters'))
          if (plain(kr.target).length > LIMITS.title) fail(WC.L('关键结果的目标值不能超过 300 个字符', 'Key-result targets must be at most 300 characters'))
          var p = kr.percent
          if (p !== null && !(typeof p === 'number' && isFinite(p) && p % 1 === 0 && p >= 0 && p <= 100)) {
            fail(WC.L('关键结果完成度必须是空（未评分）或 0-100 的整数', 'Key-result percent must be null (unscored) or an integer from 0 to 100'))
          }
        })
      })
    },

    // ── Settings / backup ─────────────────────────────
    saveSettings: function (patch) {
      state.settings = Object.assign({}, state.settings, patch)
      // Store only customised prompts so an untouched template follows the UI language
      var saved = Object.assign({}, state.settings)
      if (saved.weeklyPrompt === DEFAULT_WEEKLY_PROMPT) delete saved.weeklyPrompt
      if (saved.monthlyPrompt === DEFAULT_MONTHLY_PROMPT) delete saved.monthlyPrompt
      if (saved.okrPrompt === DEFAULT_SETTINGS.okrPrompt) delete saved.okrPrompt
      return AIPA.data.set('settings', saved).then(emit)
    },

    exportData: function () {
      return {
        app: 'aipa-work-calendar',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: nowIso(),
        tasks: state.tasks,
        reports: state.reports,
        sources: state.sources.map(function (s) {
          // Never export access tokens
          var cfg = Object.assign({}, s.config)
          delete cfg.token
          return Object.assign({}, s, { config: cfg })
        }),
        personDays: state.personDays,
        okrs: state.okrs,
        settings: state.settings,
      }
    },

    importData: function (data) {
      if (!data || data.app !== 'aipa-work-calendar') fail(WC.L('不是工作日历导出的数据文件', 'Not a Work Calendar export file'))
      REQUIRED_COLLECTIONS.forEach(function (k) {
        if (!Array.isArray(data[k])) fail(WC.L('数据文件缺少 ', 'Data file is missing the ') + k + WC.L(' 字段', ' field'))
        state[k] = data[k]
      })
      // A schema-v1 export has no okrs key; that is a valid old backup, not corruption
      state.okrs = Array.isArray(data.okrs) ? data.okrs : []
      if (data.settings) state.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings)
      return Promise.all(COLLECTIONS.concat(['settings']).map(function (k) { return AIPA.data.set(k, state[k]) })).then(emit)
    },
  }

  WC.store = store
})()
