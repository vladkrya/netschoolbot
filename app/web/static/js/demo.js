// Демо-режим: те же ответы, что у настоящего API, но выдуманные браузером.
//
// Данные детерминированы (зерно — дата и номер урока), поэтому при каждом
// открытии дневник тот же. Всё настраивается в меню ☰ → «Настройки демо»,
// настройки лежат в localStorage и сервер не трогают.
'use strict';

const KEY = 'ns-demo';

const SUBJECTS = [
  ['Русский язык', '12 кабинет русского языка', 'Васильковая Лира Эдуардовна'],
  ['Литература', '12 кабинет русского языка', 'Васильковая Лира Эдуардовна'],
  ['Алгебра', '4 кабинет математики', 'Циркулев Аркадий Гипотенузович'],
  ['Геометрия', '4 кабинет математики', 'Циркулев Аркадий Гипотенузович'],
  ['Физика', '21 кабинет физики', 'Ньютонова Ампера Вольтовна'],
  ['Химия', '18 кабинет химии', 'Колбочкина Реактива Титановна'],
  ['Английский язык', '9 кабинет', 'Грамматикс Дженни Олеговна'],
  ['История', '7 кабинет истории', 'Летописцев Хронос Архивович'],
  ['Биология', '16 кабинет биологии', 'Ромашкина Флора Тычинковна'],
  ['Информатика и ИКТ', '30 компьютерный класс', 'Байтов Кэш Процессорович'],
  ['Физическая культура', 'спортзал', 'Скакалкин Марафон Эстафетович'],
  ['География', '14 кабинет географии', 'Меридианова Карта Глобусовна'],
];

const TOPICS = {
  'Алгебра': ['Линейные уравнения', 'Неравенства', 'Квадратичная функция', 'Системы уравнений'],
  'Физика': ['Второй закон Ньютона', 'Третий закон Ньютона', 'Импульс тела', 'Работа и мощность'],
  'Русский язык': ['Союзы', 'Сложноподчинённое предложение', 'Причастный оборот'],
  'История': ['Реформы Петра I', 'Эпоха дворцовых переворотов', 'Отечественная война 1812 года'],
};

const TIMES = [
  ['08:00', '08:40'], ['08:55', '09:35'], ['09:50', '10:30'], ['10:45', '11:25'],
  ['11:40', '12:20'], ['12:25', '13:05'], ['13:20', '14:00'],
];

const DEFAULTS = {
  student: 'Пятёркин Отличник',
  school: 'Демо-школа №1',
  children: ['Пятёркин Отличник', 'Пятёркина Умница'],
  child: 0,
  lessons: 6,
  density: 35,
  absences: true,
  saturday: false,
  notifications: { telegram: true, grades: true, changes: true, deletes: true, homework: true, mail: false, weekly_summary: false },
  sent: [],
};

export function demoConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveDemoConfig(patch) {
  const next = { ...demoConfig(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* без хранилища демо живёт до перезагрузки */
  }
  return next;
}

export function resetDemoConfig() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* нечего сбрасывать */
  }
}

/* ────────────────────────── Генерация ────────────────────────── */

function seeded(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => new Date(`${s}T00:00:00`);
const todayIso = () => iso(new Date());

function yearStart(today = new Date()) {
  const year = today.getMonth() >= 8 ? today.getFullYear() : today.getFullYear() - 1;
  return year;
}

function quarters() {
  const y = yearStart();
  return [
    { key: 'q1', label: '1 четверть', start: `${y}-09-01`, end: `${y}-10-31` },
    { key: 'q2', label: '2 четверть', start: `${y}-11-01`, end: `${y + 1}-01-08` },
    { key: 'q3', label: '3 четверть', start: `${y + 1}-01-09`, end: `${y + 1}-03-31` },
    { key: 'q4', label: '4 четверть', start: `${y + 1}-04-01`, end: `${y + 1}-08-31` },
  ];
}

function quarterOf(date) {
  return quarters().find((q) => q.start <= date && date <= q.end)?.key || null;
}

function buildDay(date, cfg) {
  const d = parse(date);
  const weekday = (d.getDay() + 6) % 7;
  const child = cfg.child || 0;
  if (weekday === 6 || (weekday === 5 && !cfg.saturday)) {
    return { date, label: '', weekday, lessons: [], marks: [], homework: [] };
  }
  const rand = seeded(`${date}:${child}`);
  const past = date < todayIso();
  // Пропуск по болезни — целый день, как бывает на самом деле.
  const sick = cfg.absences && past && weekday === 0 && rand() < 0.35;
  const count = Math.max(3, Math.min(7, Number(cfg.lessons) || 6)) - (rand() < 0.3 ? 1 : 0);

  const lessons = [];
  const offset = Math.floor(rand() * SUBJECTS.length);
  for (let n = 0; n < count; n += 1) {
    const [subject, room, teacher] = SUBJECTS[(offset + n * 5 + weekday) % SUBJECTS.length];
    const topics = TOPICS[subject];
    const topic = topics ? topics[Math.floor(rand() * topics.length)] : '';
    const marks = [];
    if (past) {
      if (sick) {
        marks.push(mark(subject, date, 'Посещаемость', '', 'Б', 1));
      } else if (rand() * 100 < cfg.density) {
        const value = pick(rand, [5, 5, 5, 4, 4, 3, 2]);
        marks.push(mark(subject, date, pick(rand, ['Ответ на уроке', 'Самостоятельная работа', 'Контрольная работа']), topic, String(value), 1 + Math.floor(rand() * 3)));
      }
    }
    const homework = rand() < 0.6
      ? [{
          subject,
          date,
          type: 'Домашнее задание',
          text: pick(rand, ['Упр. 23 стр. 27', '§7, стр. 26-28', '№795, №798, №799', 'Выучить записи в тетради', 'Подготовить сообщение']),
          attachments: rand() < 0.2 ? [{ id: 1, name: 'Задание.docx' }] : [],
          id: Math.floor(rand() * 1e6),
          comment: rand() < 0.3 ? 'Решать в тетради для домашних работ, с подробным решением.' : '',
        }].map((h) => ({ ...h, key: demoKey(`${h.date}|${h.subject}|${h.text}`) }))
      : [];
    lessons.push({
      number: n + 1,
      subject,
      time: `${TIMES[n][0]}–${TIMES[n][1]}`,
      start: TIMES[n][0],
      end: TIMES[n][1],
      room: rand() < 0.85 ? room : '',
      teacher,
      topic: past || date === todayIso() ? topic : '',
      marks,
      homework,
    });
  }
  return {
    date,
    label: '',
    weekday,
    lessons,
    marks: lessons.flatMap((l) => l.marks),
    homework: lessons.flatMap((l) => l.homework),
  };
}

function mark(subject, date, type, topic, value, weight) {
  const numeric = Number(value);
  return {
    subject,
    title: type,
    // Как у настоящего API: у работы на уроке названия обычно нет, тема — урока.
    topic: '',
    lesson_topic: topic,
    type,
    date,
    mark: value,
    weight,
    numeric: Number.isFinite(numeric) ? numeric : null,
    quarter: quarterOf(date),
  };
}

function pick(rand, items) {
  return items[Math.floor(rand() * items.length)];
}

function daysBetween(start, end, cfg) {
  const out = [];
  for (let d = parse(start); iso(d) <= end; d.setDate(d.getDate() + 1)) out.push(buildDay(iso(d), cfg));
  return out;
}

function weightedAverage(marks) {
  let total = 0;
  let weights = 0;
  for (const m of marks) {
    if (!Number.isFinite(m.numeric)) continue;
    total += m.numeric * m.weight;
    weights += m.weight;
  }
  return weights ? total / weights : null;
}

/* ─────────────────────────── Ответы API ─────────────────────────── */

const ok = (data) => ({ ok: true, data, stale: false });

function mondayOffset(weeks) {
  const d = new Date();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + weeks * 7);
  return d;
}

const MAIL = [
  { id: 1, subject: 'Родительское собрание в четверг', author: 'Звонкова Перемена Уроковна', text: 'Уважаемые родители!\nСобрание состоится в четверг в 18:00 в кабинете 12.', days: 1, read: false },
  { id: 2, subject: 'Сроки сдачи проектов', author: 'Дедлайнова Проекта Сроковна', text: 'Проекты по информатике принимаются до конца месяца.', days: 7, read: false },
  { id: 3, subject: 'Экскурсия в музей', author: 'Летописцев Хронос Архивович', text: 'В субботу идём в краеведческий музей, сбор у школы в 10:00.', days: 15, read: true },
];

/** Стабильный ключ задания в демо: на сервере это отпечаток записи. */
function demoKey(text) {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash.toString(16).padStart(8, '0').repeat(2);
}

const demoNotes = [];

/** Ответ помощника в демо: о слабом предмете, о завтрашнем дне или общий. */
async function demoAssistant(messages) {
  const question = String(messages.at(-1)?.content || '').toLowerCase();
  const { data: marks } = await demoApi('/api/marks');
  const rated = marks.subjects.filter((s) => s.average != null).sort((a, b) => a.average - b.average);
  const fmt = (value) => value.toFixed(2).replace('.', ',');
  let reply;
  if (/завтра|расписан|урок/.test(question)) {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const { data } = await demoApi(`/api/diary?week=0`);
    const day = data.days.find((d) => d.date === iso(tomorrow));
    const list = (day?.lessons || []).map((l, i) => `${i + 1}. ${l.subject}${l.homework.length ? ` — ${l.homework[0].text}` : ''}`);
    reply = list.length ? `Завтра ${list.length} уроков:\n${list.join('\n')}` : 'Завтра уроков нет — выходной.';
  } else {
    const weak = rated[0];
    // Сколько пятёрок подряд поднимут средний до порога (без учёта весов).
    const fives = (target) => Math.max(1, Math.ceil((target - weak.average) * weak.count / (5 - target)));
    const word = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'пятёрка'
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'пятёрки' : 'пятёрок');
    const toFour = weak && weak.average < 3.6 ? fives(3.6) : 0;
    reply = weak
      ? `Слабее всего сейчас ${weak.subject}: средний ${fmt(weak.average)}.${toFour ? ` До «4» — ${toFour} ${word(toFour)} подряд.` : ''} До «5» — ${fives(4.6)} ${word(fives(4.6))}. Лучше всего идут ${rated.at(-1).subject} (${fmt(rated.at(-1).average)}) и ${rated.at(-2).subject} (${fmt(rated.at(-2).average)}).`
      : 'Оценок пока нет — спросите позже.';
  }
  return ok({ reply, left: 20 });
}
const demoAnswers = {};

const demoTeacherTotals = new Map();

export async function demoApi(path, options = {}) {
  // Небольшая задержка — чтобы в демо были видны анимации загрузки.
  await new Promise((resolve) => setTimeout(resolve, 250));
  const cfg = demoConfig();
  const url = new URL(path, 'https://demo.local');
  const route = url.pathname;
  const body = options.body ? JSON.parse(options.body) : {};

  if (route === '/api/profile') {
    const students = cfg.children.length ? cfg.children : [cfg.student];
    return ok({
      name: students[cfg.child] || cfg.student,
      school: cfg.school,
      students: students.map((name, id) => ({ id, name, current: id === cfg.child })),
      notifications: cfg.notifications,
      interval_minutes: 5,
      quiet_hours: 'Отключены',
      enabled: true,
      timezone: 'Europe/Moscow',
      timezones: [{ id: 'Europe/Moscow', name: 'Москва' }],
      status: { running: true, last_ok_at: new Date().toISOString(), queued: 0 },
      teacher_journal: true,
    });
  }

  // Небольшой, но полный снимок учительского журнала для ручной проверки
  // интерфейса и скриншотов: классы, четверти, оценки и средние.
  if (route === '/api/teacher/journal/filter') {
    return ok({
      classes: [{ id: 1, name: '5а' }, { id: 2, name: '5б' }],
      subjectGroups: [{ id: 10, name: 'Алгебра' }, { id: 11, name: 'Геометрия' }],
      subjectsByClass: {
        '1': [{ id: 10, name: 'Алгебра' }],
        '2': [{ id: 11, name: 'Геометрия' }],
      },
      terms: [{ id: 101, name: '1 четверть' }, { id: 102, name: '2 четверть' },
        { id: 103, name: '3 четверть' }, { id: 104, name: '4 четверть' }],
      yearId: 2026,
    });
  }
  if (route === '/api/teacher/journal/totals' && options.method === 'POST') {
    for (const { studentId, mark } of body.marks) {
      demoTeacherTotals.set(`${body.subject_group_id}:${body.term_id}:${studentId}`, mark);
    }
    return { ok: true };
  }
  if (route === '/api/teacher/journal') {
    const students = ['Алексей Воронов', 'Мария Ильина', 'София Петрова'].map((fullName, index) => ({ id: index + 1, fullName }));
    const earlier = ['101', '103'].includes(url.searchParams.get('term_id'));
    return ok({ journals: [{
      className: url.searchParams.get('class_id') === '2' ? '5б' : '5а',
      subjectGroupName: url.searchParams.get('subject_group_id') === '11' ? 'Геометрия' : 'Алгебра',
      students,
      totalMarks: students.flatMap(({ id }) => {
        const mark = demoTeacherTotals.get(`${url.searchParams.get('subject_group_id')}:${url.searchParams.get('term_id')}:${id}`);
        return mark == null ? [] : [{ studentId: id, mark }];
      }),
      classMeeting: ({ 101: ['2026-10-04', '2026-10-11', '2026-10-18'],
        102: ['2026-11-01', '2026-11-08', '2026-11-15'],
        103: ['2027-02-07', '2027-02-14', '2027-02-21'],
        104: ['2027-04-04', '2027-04-11', '2027-04-18'],
      }[url.searchParams.get('term_id')] || []).map((date, index) => ({ id: index + 1, date })),
      assignments: [{ id: 1, classMeetingId: 1, assignmentName: 'Самостоятельная работа' },
        { id: 2, classMeetingId: 2, assignmentName: 'Контрольная работа', weight: 3 }, { id: 3, classMeetingId: 3, assignmentName: 'Тест' }],
      marks: earlier ? [
        { studentId: 1, assignmentId: 1, mark: '5' },
        { studentId: 2, assignmentId: 2, mark: '5' },
        { studentId: 3, assignmentId: 1, mark: '4' },
      ] : [{ studentId: 1, assignmentId: 1, mark: '5' }, { studentId: 1, assignmentId: 2, mark: '4' },
        { studentId: 2, assignmentId: 1, mark: '4' }, { studentId: 2, assignmentId: 3, mark: '5' },
        { studentId: 3, assignmentId: 2, mark: '3' }],
      attendance: [{ studentId: 1, classMeetingId: 1, reason: 'УП' },
        { studentId: 2, classMeetingId: 2, reason: 'ОТ' },
        { studentId: 3, classMeetingId: 3, reason: 'Б' }],
      avgMarks: (earlier ? [5, 5, 4] : [4.25, 4.5, 3])
        .map((avgMark, index) => ({ studentId: index + 1, avgMark })),
    }] });
  }

  if (route === '/api/diary') {
    const week = Number(url.searchParams.get('week') || 0);
    const start = mondayOffset(week - 1);
    const end = mondayOffset(week + 2);
    end.setDate(end.getDate() - 1);
    return ok({ days: daysBetween(iso(start), iso(end), cfg), week });
  }

  if (route === '/api/marks') {
    const qs = quarters();
    const now = todayIso();
    const current = qs.find((q) => q.start <= now && now <= q.end) || qs[0];
    const days = daysBetween(qs[0].start, current.end, cfg);
    const bySubject = new Map();
    for (const day of days) {
      for (const lesson of day.lessons) {
        const entry = bySubject.get(lesson.subject) || { subject: lesson.subject, marks: [], lessons: {}, teacher: lesson.teacher };
        const key = quarterOf(day.date) || '';
        entry.lessons[key] = entry.lessons[key] || { total: 0, done: 0 };
        entry.lessons[key].total += 1;
        // Сегодняшний урок засчитывается только после звонка с него.
        const clock = new Date().toTimeString().slice(0, 5);
        if (day.date < now || (day.date === now && lesson.end && lesson.end <= clock)) entry.lessons[key].done += 1;
        entry.marks.push(...lesson.marks);
        bySubject.set(lesson.subject, entry);
      }
    }
    const subjects = [...bySubject.values()]
      .sort((a, b) => a.subject.localeCompare(b.subject, 'ru'))
      .map((s) => ({ ...s, average: weightedAverage(s.marks), count: s.marks.length }));
    return ok({
      subjects,
      average: weightedAverage(subjects.flatMap((s) => s.marks)),
      current_quarter: current.key,
      quarters: qs,
      year: `${yearStart()}/${yearStart() + 1}`,
    });
  }

  // Уроки ещё не начавшегося периода — экран предмета спрашивает их отдельно.
  if (route === '/api/marks/lessons') {
    const period = quarters().find((q) => q.key === url.searchParams.get('quarter'));
    if (!period) return ok({ quarter: null, lessons: null });
    const lessons = {};
    for (const day of daysBetween(period.start, period.end, cfg)) {
      for (const lesson of day.lessons) {
        lessons[lesson.subject] = lessons[lesson.subject] || { total: 0, done: 0 };
        lessons[lesson.subject].total += 1;
      }
    }
    return ok({ quarter: period.key, lessons });
  }

  // Средний балл класса (в настоящем приложении — мобильное API): чуть ниже
  // ученика-отличника, у каждого предмета свой.
  if (route === '/api/subject') {
    const subject = url.searchParams.get('subject') || '';
    const { data } = await demoApi('/api/marks');
    const mine = data.subjects.find((s) => s.subject === subject)?.average;
    if (mine == null) return ok({ available: false });
    const shift = (demoKey(subject).charCodeAt(0) % 5) / 10 + 0.15;
    return ok({ available: true, class_average: Math.max(2, Math.round((mine - shift) * 100) / 100) });
  }

  // Снимки среднего класса: перед последними работами и после каждой из них.
  if (route === '/api/subject/class-history') {
    const subject = url.searchParams.get('subject') || '';
    const quarter = url.searchParams.get('quarter') || '';
    const { data: now } = await demoApi(`/api/subject?subject=${encodeURIComponent(subject)}`);
    const { data } = await demoApi('/api/marks');
    const stamps = (data.subjects.find((s) => s.subject === subject)?.marks || [])
      .filter((mark) => /^[2-5]$/.test(mark.mark) && (!quarter || !mark.quarter || mark.quarter === quarter))
      .map((mark) => mark.marked_at || `${mark.date}T15:00:00`)
      .sort().slice(-3);
    if (!now.available || !stamps.length) return ok({ history: [] });
    const seed = demoKey(subject).charCodeAt(1);
    let value = now.class_average;
    const history = [];
    [...stamps].reverse().forEach((stamp, i) => {
      const after = new Date(stamp);
      after.setHours(after.getHours() + 2);
      history.unshift({ at: after.toISOString(), value });
      const step = ((seed + i) % 2 ? 1 : -1) * 0.06 * (i + 1);
      value = Math.min(5, Math.max(2, Math.round((value + step) * 100) / 100));
    });
    const first = new Date(stamps[0]);
    first.setDate(first.getDate() - 2);
    history.unshift({ at: first.toISOString(), value });
    return ok({ history });
  }

  if (route === '/api/class-averages') {
    const { data } = await demoApi('/api/marks');
    const averages = {};
    for (const { subject, average } of data.subjects) {
      if (average == null) continue;
      const shift = (demoKey(subject).charCodeAt(0) % 5) / 10 + 0.15;
      averages[subject] = Math.max(2, Math.round((average - shift) * 100) / 100);
    }
    return ok({ available: true, averages });
  }

  // ИИ-помощник в демо отвечает заготовками по демо-оценкам и расписанию.
  if (route === '/api/assistant') return demoAssistant(body.messages || []);

  if (route === '/api/homework/done') {
    if (options.method === 'POST') {
      const done = new Set(cfg.done || []);
      if (body.done) done.add(body.key);
      else done.delete(body.key);
      saveDemoConfig({ done: [...done] });
      return ok({ key: body.key, done: Boolean(body.done) });
    }
    return ok({ keys: cfg.done || [] });
  }

  if (route === '/api/homework') {
    const past = url.searchParams.get('past') === '1';
    const start = past ? mondayOffset(-4) : mondayOffset(0);
    const end = past ? new Date() : mondayOffset(3);
    const items = daysBetween(iso(start), iso(end), cfg)
      .flatMap((d) => d.homework)
      .map((h) => ({ ...h, label: '', key: h.key || demoKey(`${h.date}|${h.subject}|${h.text}`) }));
    return ok({ items });
  }

  if (/^\/api\/homework\/\d+\/comment$/.test(route)) {
    // Комментарий есть не у каждого задания — как в жизни.
    const id = Number(route.split('/')[3]);
    return ok({ comment: id % 2 ? 'Решать в тетради для домашних работ, с подробным решением.' : '' });
  }

  if (route === '/api/mail') {
    const inDeleted = url.searchParams.get('folder') === 'Deleted';
    const messages = MAIL.filter((m) => Boolean(m.deleted) === inDeleted).map((m) => {
      const sent = new Date();
      sent.setDate(sent.getDate() - m.days);
      return { id: m.id, subject: m.subject, author: m.author, sent: iso(sent), read: m.read };
    });
    return ok({ messages, page: 1, pages: 1 });
  }

  if (route === '/api/mail/recipients') {
    return ok({
      items: SUBJECTS.filter((s, i, all) => all.findIndex((x) => x[2] === s[2]) === i).map(([subject, , teacher], id) => ({
        id: String(id),
        name: teacher,
        organization: `Учитель: ${subject}`,
      })),
    });
  }

  if (route === '/api/mail/send') {
    saveDemoConfig({ sent: [...cfg.sent, { ...body, at: Date.now() }] });
    return { ok: true };
  }

  if (route === '/api/mail/read-all') {
    const ids = (body?.ids || []).map(String);
    MAIL.forEach((m) => { if (ids.includes(String(m.id))) m.read = true; });
    return ok({ read: body?.ids || [] });
  }

  const moveMatch = route.match(/^\/api\/mail\/(\d+)(\/restore)?$/);
  if (moveMatch && (options.method === 'DELETE' || moveMatch[2])) {
    const message = MAIL.find((m) => String(m.id) === moveMatch[1]);
    if (message) message.deleted = !moveMatch[2];
    return { ok: true };
  }

  const mailMatch = route.match(/^\/api\/mail\/(\d+)$/);
  if (mailMatch) {
    const message = MAIL.find((m) => String(m.id) === mailMatch[1]) || MAIL[0];
    message.read = true;
    const sent = new Date();
    sent.setDate(sent.getDate() - message.days);
    return ok({ ...message, sent: iso(sent), attachments: [] });
  }

  if (route === '/api/announcements') {
    return ok({
      items: [
        {
          title: 'Осторожно: мошенники',
          text: 'Мошенники присылают «видеоинструкции от Банка России». Не переходите по ссылкам из незнакомых чатов и никому не сообщайте коды из SMS.',
          author: 'Администрация школы',
          posted: iso(mondayOffset(-1)),
          attachments: [],
        },
        {
          title: 'Каникулы',
          text: 'Осенние каникулы продлятся с 26 октября по 4 ноября.',
          author: 'Директор',
          posted: iso(mondayOffset(-3)),
          attachments: [],
        },
      ],
    });
  }

  if (route === '/api/settings/notifications') {
    const notifications = { ...cfg.notifications, [body.key]: Boolean(body.value) };
    saveDemoConfig({ notifications });
    return ok(notifications);
  }

  if (route === '/api/settings/reminder') {
    const notifications = { ...cfg.notifications, reminder_hour: Number(body.hour) || 18 };
    saveDemoConfig({ notifications });
    return ok(notifications);
  }

  if (route === '/api/settings/marks-filter') {
    const values = (body.values || []).length === 4 ? [] : body.values || [];
    const notifications = { ...cfg.notifications, marks_filter: values };
    saveDemoConfig({ notifications });
    return ok(notifications);
  }

  // Свои задачи в демо живут до перезагрузки страницы.
  if (route === '/api/notes') {
    if (options.method === 'POST') {
      const note = { id: demoNotes.length + 1, date: body.date, subject: body.subject || '', text: body.text, done: false,
        time: body.time || '', remind: body.time ? body.remind ?? null : null };
      demoNotes.push(note);
      return ok(note);
    }
    return ok({ items: demoNotes.filter((note) => !note.deleted) });
  }
  const noteMatch = route.match(/^\/api\/notes\/(\d+)$/);
  if (noteMatch) {
    const note = demoNotes.find((item) => item.id === Number(noteMatch[1]));
    if (note && body.delete) note.deleted = true;
    else if (note) {
      if ('done' in body) note.done = Boolean(body.done);
      for (const key of ['text', 'date', 'subject', 'time', 'remind']) if (key in body) note[key] = body[key];
      if (!note.time) note.remind = null;
    }
    return ok(note ? { ...note } : {});
  }

  if (route === '/api/student') {
    saveDemoConfig({ child: Number(body.id) || 0 });
    return ok({ name: cfg.children[Number(body.id)] || cfg.student });
  }

  if (route === '/api/history') {
    const items = daysBetween(iso(mondayOffset(-1)), todayIso(), cfg)
      .flatMap((d) => d.lessons.flatMap((l) => l.marks.map((m) => ({ ...m, subject: l.subject, date: d.date }))))
      .slice(-15)
      .reverse()
      .map((m, id) => ({
        // Для показа — и исправленные, и удалённые, не только новые.
        id, kind: id % 5 === 2 ? 'changed' : id % 7 === 4 ? 'deleted' : 'new',
        subject: m.subject, date: m.date, title: m.title || m.type || '',
        mark: m.mark ?? m.value ?? '', old: '3', new: m.mark ?? m.value ?? '', seen: `${m.date}T15:00:00Z`,
      }));
    return ok({ items });
  }

  if (route === '/api/bells') {
    // Звонки школы: обычная сетка Пн–Пт и короткая суббота.
    const times = [['08:30', '09:10'], ['09:20', '10:00'], ['10:15', '10:55'], ['11:10', '11:50'], ['12:00', '12:40'], ['12:50', '13:30']];
    const items = [];
    for (let weekday = 1; weekday <= 6; weekday += 1) {
      times.slice(0, weekday === 6 ? 4 : 6).forEach(([start, end], index) =>
        items.push({ weekday, shift: 1, number: index + 1, start, end, used: true }));
    }
    return ok({ items });
  }

  const answer = route.match(/^\/api\/homework\/(\d+)\/answer(\/text)?$/);
  if (answer) {
    demoAnswers[answer[1]] ||= { text: '', files: [] };
    if (answer[2]) demoAnswers[answer[1]].text = String(body.text || '').trim();
    return ok({ available: true, ...demoAnswers[answer[1]] });
  }

  if (route === '/api/pwa-link') {
    return ok({ url: location.href });
  }

  // Отсчёт: ближайшие каникулы по общим датам и ЕГЭ — как у 11 класса.
  if (route === '/api/countdown') {
    const now = todayIso();
    const y = yearStart();
    const holidays = [
      ['Осенние каникулы', `${y}-10-25`, `${y}-11-03`], ['Зимние каникулы', `${y}-12-31`, `${y + 1}-01-11`],
      ['Весенние каникулы', `${y + 1}-03-28`, `${y + 1}-04-05`], ['Летние каникулы', `${y + 1}-06-01`, `${y + 1}-08-31`],
    ];
    const current = holidays.find(([, start, end]) => start <= now && now <= end);
    const next = holidays.find(([, start]) => start > now);
    const pick = current || next;
    return ok({
      vacation: pick ? { label: pick[0], start: pick[1], end: pick[2], now: Boolean(current) } : null,
      vacation_exact: false,
      exam: { name: 'ЕГЭ', start: `${y + 1}-06-01`, confirmed: false },
    });
  }

  if (route === '/api/search') {
    const words = (url.searchParams.get('q') || '').toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);
    const fits = (text) => words.every((word) => text.toLowerCase().replace(/ё/g, 'е').includes(word));
    const y = yearStart();
    const homework = daysBetween(`${y}-09-01`, todayIso(), cfg).flatMap((d) => d.homework)
      .filter((h) => fits(`${h.subject} ${h.text} ${h.topic || ''}`)).reverse().slice(0, 50)
      .map((h) => ({ ...h, label: '', key: h.key || demoKey(`${h.date}|${h.subject}|${h.text}`) }));
    const mail = MAIL.filter((m) => fits(`${m.subject} ${m.author}`)).map((m) => {
      const sent = new Date();
      sent.setDate(sent.getDate() - m.days);
      return { id: m.id, subject: m.subject, author: m.author, sent: iso(sent), read: m.read };
    });
    return ok({ homework, mail, failed: [], since: `${y}-09-01` });
  }

  // Сводка по детям: у каждого ребёнка свой выдуманный дневник.
  if (route === '/api/children') {
    const names = cfg.children.length ? cfg.children : [cfg.student];
    if (names.length < 2) return ok({ children: [] });
    const now = todayIso();
    const current = quarters().find((q) => q.start <= now && now <= q.end) || quarters()[0];
    const children = names.map((name, id) => {
      const days = daysBetween(current.start, now, { ...cfg, child: id, student: name });
      const marks = days.flatMap((d) => d.lessons.flatMap((l) => l.marks.map((m) => ({ ...m, subject: l.subject, date: d.date }))));
      const bySubject = new Map();
      for (const mark of marks) bySubject.set(mark.subject, [...(bySubject.get(mark.subject) || []), mark]);
      const tomorrow = daysBetween(now, iso(new Date(Date.now() + 86400000)), { ...cfg, child: id }).flatMap((d) => d.homework);
      return {
        id, name, current: id === cfg.child, period: current.label,
        average: weightedAverage(marks), count: marks.length,
        recent: marks.slice(-6).reverse().map((m) => ({ subject: m.subject, mark: m.mark, date: m.date, weight: m.weight || 1 })),
        debts: [],
        low: [...bySubject].map(([subject, items]) => ({ subject, average: weightedAverage(items) }))
          .filter((s) => s.average != null && s.average < 3.5),
        homework: { total: tomorrow.length, left: tomorrow.length },
      };
    });
    return ok({ children });
  }

  const error = new Error('В демо это недоступно');
  error.reason = 'demo';
  throw error;
}
