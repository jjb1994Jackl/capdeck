import './orchestrate.css';

type Card = {
  id: number;
  title: string;
  text: string;
  about: string;
  rule: string;
  lane: string;
  state: string;
  kind: string;
  options: string[];
  recommend: number | null;
};
type Event = { type: string; subject: string; summary: string };
type Run = {
  id: number;
  rule: string;
  agent: string;
  state: string;
  summary: string;
  error: string;
  session: string | null;
  events: Event[];
  claimedAt: string | null;
  createdAt: string;
  finishedAt: string | null;
  stopping: boolean;
};
type Line = {
  name: string;
  agent: string;
  every: string | null;
  next: string | null;
  paused: { reason: string } | null;
};
type State = {
  artifactsByMission?: Record<string, string[]>;
  online: boolean;
  cards: Card[];
  recentCards: Card[];
  runs: Run[];
  lines: Line[];
};
type Fact = { seq: number; at: string; type: string };
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const dialog = byId<HTMLDialogElement>('details'),
  form = byId<HTMLFormElement>('mission');
type Workflow = {
  planner?: string;
  defaultRule?: string;
  rules: Array<{ id: string; label: string; option?: string; handoffs?: string[]; hint?: string; manual?: boolean }>;
  artifactStyle?: string[];
};
let artifactRoots: string[] = [], artifactAliases: string[] = [];
let workflow: Workflow = { rules: [] };
let ruleLabels: Record<string, string> = {};
const workflowRule = (name: string) => workflow.rules.find(rule => rule.id === name);
const statuses: Record<string, string> = {
  queued: '排队中',
  claimed: '执行中',
  done: '已完成',
  failed: '失败',
  cancelled: '已停止',
  unknown: '状态待核对',
  nothing: '无需处理',
  stopped: '已停止',
};
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function message(id: string, value: string) {
  const n = byId(id);
  n.textContent = value;
  n.hidden = !value;
}
function formatTime(s: string) {
  return new Date(s).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
function action(label: string, fn: () => Promise<void>, cls = '') {
  const b = node('button', label, cls);
  b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      message('error', e instanceof Error ? e.message : String(e));
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
async function api<T>(path: string, body?: unknown, key?: string): Promise<T> {
  const response = await fetch(
    '/api/autoloop/' + path,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data as T;
}
async function change(path: string, body: object, summary: string) {
  await api(path, body);
  message('feedback', summary);
  await refresh();
}
function openDialog(title: string) {
  byId('dialog-title').textContent = title;
  byId('inspect').replaceChildren();
  if (!dialog.open) dialog.showModal();
}
byId('close').onclick = () => dialog.close();
async function showArtifact(path: string) {
  const url = '/api/autoloop/artifact?path=' + encodeURIComponent(path);
  if (/\.(png|jpg)$/i.test(path)) {
    openDialog(path.split('/').at(-1) || '产物');
    const img = node('img');
    img.src = url;
    img.alt = path;
    img.onerror = () => {
      byId('inspect').replaceChildren(node('p', '预览图片加载失败'));
    };
    byId('inspect').append(img);
    return;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error('预览失败（' + r.status + '）');
  openDialog(path.split('/').at(-1) || '产物');
  byId('inspect').append(node('pre', await r.text()));
}
function artifacts(text: string, thumbnails = false) {
  const box = node('div');
  const paths = new Set<string>();
  for (const root of [...artifactRoots, ...artifactAliases]) {
    const prefix = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(prefix + String.raw`[/\\][^\r\n<>"` + '`' + String.raw`|]+?\.(?:md|png|jpe?g|json)\b`, 'gi');
    for (const path of text.match(pattern) ?? []) paths.add(path);
  }
  for (const path of paths) {
    const filename = path.split(/[/\\]/).at(-1) || path;
    const mission = /[/\\]missions[/\\][^/\\]+[/\\](.+)$/i.exec(path);
    const rootIndex = Math.max(artifactRoots.findIndex(root => path.startsWith(root + '/')), artifactAliases.findIndex(root => path.startsWith(root + '/')));
    const style = workflow.artifactStyle?.[rootIndex];
    const reviewCopy = /^grok-review\/([0-9a-f]{64})\//i.exec(mission?.[1] || '');
    let label = mission?.[1] ? '任务目录 · ' + mission[1] : filename;
    if (style === 'draft' && mission?.[1]) label = 'Grok 原稿 · ' + mission[1];
    else if (style === 'reviewed' && reviewCopy?.[1]) label = 'Gemini 审核副本 · ' + filename + ' · ' + reviewCopy[1].slice(0, 8);
    const b = action(label, () => showArtifact(path), 'art link');
    b.title = path;
    if (thumbnails && /\.(png|jpg)$/i.test(path)) {
      const img = node('img', '', 'thumb');
      img.loading = 'lazy';
      img.src = '/api/autoloop/artifact?path=' + encodeURIComponent(path);
      img.alt = path.split('/').at(-1) || '产物';
      b.append(img);
    }
    box.append(b);
  }
  return box;
}
function renderCards(cards: Card[]) {
  byId('count').textContent = String(cards.length);
  const box = byId('cards');
  box.replaceChildren();
  if (!cards.length) {
    box.append(node('div', '当前没有待处理的卡片', 'empty'));
    return;
  }
  for (const c of cards) {
    const el = node('article', '', 'card');
    el.append(node('h3', c.title), node('p', c.text), artifacts(c.about + '\n' + c.text, true));
    const buttons = node('div', '', 'buttons');
    if (c.kind === 'ask') {
      const note = node('textarea');
      note.rows = 1;
      note.placeholder = '退回或补充意见';
      note.setAttribute('aria-label', note.placeholder);
      el.append(note);
      c.options.forEach((label, i) =>
        buttons.append(
          action(
            label,
            async () => {
              const withReason = label.includes('退回') && note.value.trim();
              await change(
                'cards/' + c.id + '/answer',
                withReason ? { text: '退回修改：' + note.value.trim() } : { choice: i },
                '已提交「' + label + '」',
              );
            },
            c.recommend === i ? 'primary' : '',
          ),
        ),
      );
      buttons.append(
        action('提交文字意见', async () => {
          if (!note.value.trim()) {
            note.focus();
            return;
          }
          await change('cards/' + c.id + '/answer', { text: note.value.trim() }, '意见已提交');
        }),
      );
      if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(c.lane || '') && Object.hasOwn(ruleLabels, c.rule)) {
        buttons.append(
          action('放行并继续派发', async () => {
            await openDispatchDialog({ rule: c.rule, subject: c.lane, initialNote: note.value.trim() });
          }),
        );
      }
    } else
      buttons.append(
        action('结案', () => change('cards/' + c.id + '/resolve', { reason: '已在编排页核对' }, '卡片已结案')),
      );
    el.append(buttons);
    box.append(el);
  }
}
async function timeline(id: number) {
  const facts = await api<Fact[]>('runs/' + id + '/why');
  openDialog('轮次 #' + id + ' · 事件记录');
  const list = node('ol', '', 'log');
  for (const f of facts) {
    const item = node('li', f.type);
    item.append(node('time', '#' + f.seq + ' · ' + formatTime(f.at), 'meta'));
    list.append(item);
  }
  byId('inspect').append(list);
}
type Approval = { id: string; title: string; detail: string; decisions: string[] };
type ApprovalGroup = { engine: string; sessionId: string; approvals: Approval[] };
async function nativeApprovals(state: State, seq: number) {
  const activeSessions = new Set(
    state.runs.filter((r) => r.state === 'claimed' && r.session?.includes(':')).map((r) => r.session!),
  );
  if (!activeSessions.size) {
    if (seq !== version) return;
    byId('native-approvals').replaceChildren();
    byId('count').textContent = String(state.cards.length);
    byId('cards').hidden = false;
    return;
  }
  let groups: ApprovalGroup[] = [];
  try {
    const response = await fetch('/api/approvals', { cache: 'no-store' });
    if (response.ok) groups = ((await response.json()).approvals || []) as ApprovalGroup[];
  } catch {
    return;
  }
  if (seq !== version) return;
  const cards = groups
    .filter((group) => activeSessions.has(`${group.engine}:${group.sessionId}`))
    .flatMap((group) => {
      const url = '/api/sessions/' + group.engine + '/' + encodeURIComponent(group.sessionId);
      return (group.approvals || []).map((a) => {
        const el = node('article', '', 'card');
        el.append(node('h3', '原应用请求确认 · ' + group.engine), node('p', a.title), node('p', a.detail, 'meta'));
        const buttons = node('div', '', 'buttons');
        for (const value of a.decisions)
          buttons.append(
            action(
              ({ accept: '允许本次', decline: '拒绝本次' } as Record<string, string>)[value] || value,
              async () => {
                const result = await fetch(url + '/approvals/' + encodeURIComponent(a.id), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ decision: value }),
                });
                if (!result.ok) throw new Error('原应用未接受决定，请刷新核对');
                await refresh();
              },
            ),
          );
        el.append(buttons);
        return el;
      });
    });
  byId('native-approvals').replaceChildren(...cards);
  byId('count').textContent = String(state.cards.length + cards.length);
  byId('cards').hidden = cards.length > 0 && !state.cards.length;
}
function renderRuns(state: State) {
  const box = byId('pipeline');
  box.replaceChildren();
  const groups = new Map<string, Run[]>();
  const sessionLanes = new Map<string, string>();
  for (const r of [...state.runs].reverse()) {
    const lane = r.events.find((e) => e.subject)?.subject;
    if (lane && r.session) sessionLanes.set(r.session, lane);
  }
  for (const r of state.runs) {
    const lane =
      r.events.find((e) => e.subject)?.subject || (r.session && sessionLanes.get(r.session)) || '#' + r.id;
    const g = groups.get(lane) || [];
    g.push(r);
    groups.set(lane, g);
  }
  if (!groups.size) box.append(node('p', '暂无任务记录', 'empty'));
  for (const [lane, group] of groups) {
    const oldest = [...group].reverse();
    const first = oldest.flatMap((r) => r.events).find((e) => e.type === 'mission.new');
    const latest = group[0];
    const hasActiveRun = group.some((r) => ['queued', 'claimed', 'unknown'].includes(r.state));
    const openCardsForLane = state.cards.filter((c) => c.lane === lane);
    const isUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(lane);
    const chain = node('article', '', 'chain');
    const chainHead = node('div', '', 'chain-head');
    const titleWrap = node('div');
    titleWrap.append(node('h3', first?.summary || group.at(-1)?.events[0]?.summary || lane));
    titleWrap.append(node('div', lane + (openCardsForLane.length ? ' · 待拍板' : ''), 'meta'));
    chainHead.append(titleWrap);
    if (isUuid && !hasActiveRun) {
      const defaultRule = openCardsForLane[0]?.rule || latest?.rule || workflow.defaultRule;
      const needsAttention = openCardsForLane.length > 0 || ['failed', 'cancelled', 'stopped'].includes(latest?.state || '');
      chainHead.append(
        action(
          needsAttention ? '继续 / 派发指令' : '追加 / 重跑指令',
          () => openDispatchDialog({ rule: defaultRule, subject: lane }),
          needsAttention ? 'primary' : '',
        ),
      );
    }
    chain.append(chainHead);
    const files = state.artifactsByMission?.[lane] || [];
    if (files.length) chain.append(artifacts(files.join('\n')));
    for (const r of oldest) {
      const row = node('div', '', 'run'),
        head = node('div', '', 'run-head');
      head.append(
        node('strong', ruleLabels[r.rule] || r.rule),
        node('span', statuses[r.state] || r.state, 'stage'),
      );
      const elapsed = Math.max(
        0,
        Math.round(
          (Date.parse(r.finishedAt || new Date().toISOString()) - Date.parse(r.claimedAt || r.createdAt)) / 1000,
        ),
      );
      head.append(node('span', r.agent + ' · ' + formatTime(r.createdAt) + ' · ' + elapsed + ' 秒', 'meta'));
      row.append(head);
      if (r.error || r.summary) row.append(node('p', r.error || r.summary));
      row.append(artifacts([r.summary, ...r.events.map((e) => e.summary)].join('\n')));
      const links = node('div', '', 'buttons');
      links.append(action('时间线', () => timeline(r.id), 'link'));
      const m = r.session?.match(/^(codex|antigravity|grok):(.+)$/);
      if (m) {
        const link = node('a', '查看原会话', 'session-link');
        link.href = '/#' + m[1] + '/' + encodeURIComponent(m[2]!);
        links.append(link);
      }
      if (['queued', 'claimed', 'unknown'].includes(r.state) && !r.stopping)
        links.append(action('停止', () => change('runs/' + r.id + '/cancel', {}, '已请求停止轮次 #' + r.id)));
      if (r.stopping) links.append(node('span', '正在停止', 'meta'));
      row.append(links);
      chain.append(row);
    }
    box.append(chain);
  }
}
const manualDialog = byId<HTMLDialogElement>('manual-run');
const manualRuleSelect = byId<HTMLSelectElement>('manual-rule');
const manualMission = byId<HTMLSelectElement>('manual-mission');
const manualNote = byId<HTMLTextAreaElement>('manual-note');
const manualSubmit = byId<HTMLButtonElement>('manual-submit');
let manualState: State | null = null;

function missionCatalog(state: State) {
  const running = new Set<string>();
  const blocked = new Map<string, Card[]>();
  for (const card of state.cards) {
    const list = blocked.get(card.lane) || [];
    list.push(card);
    blocked.set(card.lane, list);
  }
  for (const run of state.runs) {
    if (['claimed', 'queued', 'unknown'].includes(run.state)) {
      for (const event of run.events) running.add(event.subject);
    }
  }
  const titles = new Map(
    state.runs
      .flatMap((run) => run.events)
      .filter((event) => event.type === 'mission.new')
      .map((event) => [event.subject, event.summary]),
  );
  const missions = new Map<string, { title: string; openCards: Card[] }>();
  for (const run of state.runs) {
    for (const event of run.events) {
      const subject = event.subject;
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(subject)) continue;
      if (running.has(subject) || missions.has(subject)) continue;
      missions.set(subject, {
        title: titles.get(subject) || event.summary || subject,
        openCards: blocked.get(subject) || [],
      });
    }
  }
  return missions;
}

function latestOrigin(state: State, rule: string, subject: string): { origin: number; event: string } | null {
  const origins = state.runs.filter((run) => run.rule === rule).sort((a, b) => b.id - a.id);
  for (const run of origins) {
    for (const { subject: s, type } of run.events) {
      if (s === subject && (workflowRule(rule)?.handoffs?.includes(type) ?? type.startsWith('mission.'))) return { origin: run.id, event: type };
    }
  }
  return null;
}

function updateManualHint() {
  if (!manualState) return;
  const rule = manualRuleSelect.value;
  const subject = manualMission.value;
  const line = manualState.lines.find((item) => item.name === rule);
  const openCards = subject ? manualState.cards.filter((c) => c.lane === subject) : [];
  if (line?.paused) {
    byId('manual-hint').textContent = '该阶段规则当前处于暂停状态，请先在「定时与规则」里点恢复。';
    manualSubmit.disabled = true;
    return;
  }
  if (!subject) {
    byId('manual-hint').textContent = '请选择要继续或派发指令的任务。';
    manualSubmit.disabled = true;
    return;
  }
  const origin = latestOrigin(manualState, rule, subject);
  const parts: string[] = [];
  if (openCards.length) parts.push(`提交后会自动关闭该任务的 ${openCards.length} 张阻塞卡片并继续执行。`);
  parts.push(
    origin
      ? `将沿用轮次 #${origin.origin}（${origin.event}）的接力上下文。`
      : '将读取该任务目录下的 brief.md 与已有产物继续执行。',
  );
  const hint = workflowRule(rule)?.hint;
  if (hint) parts.push(hint);
  byId('manual-hint').textContent = parts.join(' ');
  manualSubmit.disabled = false;
}

async function openDispatchDialog({
  rule = workflow.defaultRule ?? '',
  subject = '',
  initialNote = '',
}: { rule?: string; subject?: string; initialNote?: string } = {}) {
  const state = await api<State>('state');
  manualState = state;
  const missions = missionCatalog(state);
  const configured = workflow.rules.filter(item => item.manual !== false);
  const options = configured.length ? configured : state.lines.map(line => ({ id: line.name, label: line.name, option: undefined }));
  manualRuleSelect.replaceChildren(...options.map(item => new Option(item.option || item.label, item.id)));
  manualRuleSelect.value = options.some(item => item.id === rule) ? rule
    : workflow.defaultRule || options[0]?.id || '';
  byId('manual-title').textContent = subject ? '继续任务 / 派发指令' : (ruleLabels[rule] || rule) + ' · 手动派发';
  manualMission.replaceChildren(new Option(missions.size ? '请选择已有任务' : '暂无可派发的空闲任务', ''));
  for (const [id, info] of missions) {
    const tag = info.openCards.length ? ' [待放行]' : '';
    manualMission.add(new Option(info.title + tag + ' · ' + id.slice(0, 8), id));
  }
  if (subject && missions.has(subject)) manualMission.value = subject;
  manualNote.value = initialNote;
  message('manual-error', '');
  updateManualHint();
  manualDialog.showModal();
}
manualRuleSelect.onchange = () => updateManualHint();
manualMission.onchange = () => updateManualHint();
byId('manual-close').onclick = () => manualDialog.close();
byId<HTMLFormElement>('manual-form').onsubmit = async (event) => {
  event.preventDefault();
  const rule = manualRuleSelect.value,
    subject = manualMission.value,
    note = manualNote.value.trim();
  if (!subject || !rule || manualSubmit.disabled) return;
  manualSubmit.disabled = true;
  message('manual-error', '');
  try {
    const state = await api<State>('state');
    manualState = state;
    const line = state.lines.find((item) => item.name === rule);
    if (!line || line.paused) throw new Error('请先恢复此规则，再派发执行。');
    const openCards = state.cards.filter((c) => c.lane === subject);
    for (const card of openCards) {
      await api('cards/' + card.id + '/resolve', {
        reason: note ? '手机/编排页放行并继续：' + note.slice(0, 200) : '编排页确认放行并继续派发',
      });
    }
    const origin = latestOrigin(state, rule, subject);
    const baseReason = origin
      ? '手动继续已有任务。请从本规则工作目录下 missions/' +
        subject +
        '/inputs/context-' +
        origin.origin +
        '-*.json 读取原接力事件，核对类型 ' +
        origin.event +
        ' 和本任务 UUID，按其原始 detail 与 brief.md 继续执行。'
      : '手动派发已有任务（UUID: ' +
        subject +
        '）。请读取 ' + (artifactRoots[0] ? artifactRoots[0] + '/' : '') + 'missions/' +
        subject +
        '/brief.md 及该目录已有产物，按当前阶段职责继续执行并接力。';
    const reason = (note ? baseReason + ' 用户补充指令：' + note : baseReason).slice(0, 980);
    await api('rules/' + encodeURIComponent(rule) + '/run', { subject, reason });
    manualDialog.close();
    message('feedback', '已向「' + (ruleLabels[rule] || rule) + '」派发继续 · ' + subject.slice(0, 8));
    await refresh();
  } catch (error) {
    message('manual-error', error instanceof Error ? error.message : String(error));
  } finally {
    updateManualHint();
  }
};
function renderRules(lines: Line[]) {
  byId('rules').replaceChildren();
  for (const l of lines) {
    const row = node('div', '', 'rule');
    row.append(node('strong', ruleLabels[l.name] || l.name));
    row.append(
      node(
        'p',
        [l.agent, l.paused ? '已暂停' : '已启用', l.every, l.next ? '下次 ' + formatTime(l.next) : '']
          .filter(Boolean)
          .join(' · '),
        'meta',
      ),
    );
    const group = node('div', '', 'buttons');
    const prefix = 'rules/' + encodeURIComponent(l.name) + '/';
    group.append(
      action(l.paused ? '恢复' : '暂停', () =>
        change(prefix + (l.paused ? 'resume' : 'pause'), {}, '规则状态已更新'),
      ),
    );
    if (l.paused) {
      group.append(node('span', '先恢复，再手动试跑。', 'meta'));
    } else {
      group.append(
        action('手动试跑', async () => {
          if (l.name === workflow.planner) {
            form.querySelector<HTMLTextAreaElement>('[name=instruction]')!.focus();
          } else if (workflowRule(l.name)?.handoffs?.length) {
            await openDispatchDialog({ rule: l.name });
          } else {
            await change(prefix + 'run', { subject: crypto.randomUUID(), reason: '编排页手动试跑' }, '已提交一次试跑');
          }
        }),
      );
    }
    row.append(group);
    byId('rules').append(row);
  }
}
let version = 0,
  oldCards = '',
  oldLines = '',
  oldRuns = '',
  requestKey = '',
  requestBody = '';
async function refresh() {
  const seq = ++version;
  try {
    const state = await api<State>('state');
    if (seq !== version) return;
    byId('connection').textContent = '调度在线';
    byId('connection').className = 'online';
    message('error', '');
    const cards = JSON.stringify(state.cards),
      lines = JSON.stringify(state.lines),
      runsSig = JSON.stringify([state.runs, state.artifactsByMission, state.cards.map((c) => c.lane)]);
    if (oldCards !== cards) {
      renderCards(state.cards);
      oldCards = cards;
    }
    if (oldLines !== lines) {
      renderRules(state.lines);
      oldLines = lines;
    }
    if (oldRuns !== runsSig || state.runs.some((r) => r.state === 'claimed')) {
      renderRuns(state);
      oldRuns = runsSig;
    }
    void nativeApprovals(state, seq);
  } catch (e) {
    if (seq !== version) return;
    byId('connection').textContent = '调度离线';
    byId('connection').className = '';
    message('error', e instanceof Error ? e.message : String(e));
  }
}
form.onsubmit = async (event) => {
  event.preventDefault();
  const fields = new FormData(form),
    instruction = String(fields.get('instruction') || '').trim();
  if (!instruction) return;
  const body = {
    preset: fields.get('preset'),
    title: String(fields.get('title') || '').trim() || instruction.slice(0, 50),
    instruction,
    targetDir: String(fields.get('targetDir') || '').trim() || undefined,
  };
  const serialized = JSON.stringify(body);
  if (requestBody !== serialized || !requestKey) {
    requestKey = crypto.randomUUID();
    requestBody = serialized;
  }
  const submit = byId<HTMLButtonElement>('submit-mission');
  submit.disabled = true;
  try {
    const result = await api<{ missionId: string }>('missions', body, requestKey);
    form.reset();
    requestKey = '';
    message('feedback', '任务已下达 · ' + result.missionId);
    await refresh();
  } catch (e) {
    message('error', e instanceof Error ? e.message : String(e));
  } finally {
    submit.disabled = false;
  }
};
async function configure() {
  const select = form.elements.namedItem('preset');
  try {
    const config = await api<{ presets: string[]; artifactRoots: string[]; artifactAliases: string[]; workflow?: Workflow }>('presets');
    artifactRoots = config.artifactRoots;
    artifactAliases = config.artifactAliases;
    workflow = config.workflow ?? { rules: [] };
    ruleLabels = Object.fromEntries(workflow.rules.map(rule => [rule.id, rule.label]));
    oldCards = oldLines = oldRuns = '';
    if (select instanceof HTMLSelectElement) select.replaceChildren(...config.presets.map(preset => node('option', preset)));
  } catch (error) {
    message('feedback', error instanceof Error ? error.message : String(error));
  }
  await refresh();
}
byId('refresh').onclick = () => void configure();
void configure();
window.setInterval(() => {
  if (!document.hidden) void refresh();
}, 5000);
