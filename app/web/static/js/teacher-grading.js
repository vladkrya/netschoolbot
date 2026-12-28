import { demo, esc, formatAverage, markValue, plural, weightedAverage } from './core.js';
import { getPref, setPref } from './prefs.js';
import { defaultThresholds, formatThreshold, validThresholds } from './grading.js';

function marksByStudent(journal) {
  const assignments = new Map((journal?.assignments || []).map((item) => [item.id, item]));
  const marks = new Map();
  for (const mark of journal?.marks || []) {
    const assignment = assignments.get(mark.assignmentId);
    if (!assignment || assignment.isNotAssigned) continue;
    const value = markValue(mark.mark);
    if (!Number.isFinite(value) || value < 1 || value > 5) continue;
    if (!marks.has(mark.studentId)) marks.set(mark.studentId, []);
    marks.get(mark.studentId).push({ mark: mark.mark, weight: mark.weight ?? assignment.weight });
  }
  return marks;
}

function quarterNumber(name) {
  const match = name.match(/(?:^|\s)([1-4]|IV|III|II|I)(?:-я)?\s+четверть/i);
  const number = match?.[1].toUpperCase();
  return Number(number) || ['I', 'II', 'III', 'IV'].indexOf(number) + 1;
}

export function mountTeacherGrading(panel, journal, periods, currentId, fetchJournal, saveTotals) {
  if (!journal.students?.length) return;
  const current = periods.find((period) => period.id === currentId);
  const quarter = quarterNumber(current?.name || '');
  const earlier = periods.filter((period) => {
    const candidate = quarterNumber(period.name);
    return candidate > 0 && candidate < quarter;
  });
  const previous = quarter === 2 || quarter === 4
    ? earlier.find((period) => quarterNumber(period.name) === quarter - 1)
    : null;
  const defaults = validThresholds(getPref('teacherThresholds')) || defaultThresholds();
  const currentStudents = new Set(journal.students.map((student) => student.id));
  panel.innerHTML = `
    <details class="teacher-grading">
      <summary>Рассчитать итоговые оценки</summary>
      <form class="teacher-grading-form">
        <p class="teacher-grading-period">Период журнала <strong>${esc(current?.name || 'Выбранный период')}</strong></p>
        ${earlier.length ? `
          <label>Добавить четверть
            <select name="other">
              <option value="">Только выбранный период</option>
              ${earlier.map((period) => `<option value="${period.id}" ${period === previous ? 'selected' : ''}>${esc(period.name)}</option>`).join('')}
            </select>
          </label>
          <label data-method>Способ расчёта
            <select name="method">
              <option value="weighted">Все оценки с весами</option>
              <option value="periods">Среднее двух четвертей</option>
            </select>
          </label>` : ''}
        <p class="teacher-hint" data-formula></p>
        <fieldset>
          <legend>Минимальный балл на оценку</legend>
          <div class="teacher-grading-thresholds">
            ${[3, 4, 5].map((grade) => `
              <label>На «${grade}»<input name="grade${grade}" inputmode="decimal" type="text"
                value="${formatThreshold(defaults[grade])}" required></label>`).join('')}
          </div>
        </fieldset>
        <label class="switch-row">
          <span>Минимальное количество оценок</span>
          <input type="checkbox" switch class="switch" name="minimumEnabled">
        </label>
        <label data-minimum hidden>Количество оценок за выбранный период
          <input type="number" name="minimum" min="1" step="1" value="3" required disabled>
        </label>
        <button type="submit" class="primary-btn">Рассчитать</button>
      </form>
      <p class="teacher-hint teacher-grading-status" role="status"></p>
      <div class="teacher-grading-results"></div>
    </details>`;

  const form = panel.querySelector('form');
  const { other, method, minimumEnabled, minimum } = form.elements;
  const minimumLabel = form.querySelector('[data-minimum]');
  const formula = form.querySelector('[data-formula]');
  const methodLabel = form.querySelector('[data-method]');
  const status = panel.querySelector('[role="status"]');
  const results = panel.querySelector('.teacher-grading-results');
  const submit = form.querySelector('button');
  const currentMarks = marksByStudent(journal);
  let calculation = 0;
  let saving = false;
  const savedMarks = new Map((journal.totalMarks || []).map((row) => [row.studentId, row.mark]));

  function updateFormula() {
    if (methodLabel) methodLabel.hidden = !other.value;
    formula.textContent = other?.value && method.value === 'periods'
      ? '(Сумма средних баллов двух четвертей) ÷ 2'
      : 'Сумма оценок, умноженных на их веса, делится на сумму весов.';
  }

  updateFormula();
  form.addEventListener('input', () => {
    minimumLabel.hidden = minimum.disabled = !minimumEnabled.checked;
    calculation++;
    submit.disabled = false;
    status.removeAttribute('data-complete');
    status.textContent = '';
    results.replaceChildren();
    updateFormula();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const thresholds = validThresholds(Object.fromEntries([3, 4, 5].map((grade) =>
      [grade, form.elements['grade' + grade].value.trim().replace(',', '.')])));
    if (!thresholds) {
      status.textContent = 'Введите пороги от 1 до 5 по возрастанию.';
      return;
    }
    setPref('teacherThresholds', thresholds);
    const minimumCount = minimumEnabled.checked ? minimum.valueAsNumber : 0;
    const request = ++calculation;
    status.removeAttribute('data-complete');
    const otherId = Number(other?.value);
    const equalPeriods = otherId && method.value === 'periods';
    submit.disabled = true;
    try {
      if (otherId) status.textContent = 'Загружаем оценки добавленной четверти…';
      const otherJournal = otherId ? await fetchJournal(otherId) : null;
      if (request !== calculation || !panel.isConnected) return;
      if (otherId && !otherJournal) {
        status.textContent = 'В добавленной четверти журнал недоступен. Выберите другой период.';
        return;
      }

      const otherMarks = marksByStudent(otherJournal);
      const students = new Map();
      for (const student of [...journal.students, ...(otherJournal?.students || [])]) {
        if (!students.has(student.id)) students.set(student.id, student);
      }
      let missingAverage = false;
      const calculated = [...students.values()].map((student, index) => {
        const first = currentMarks.get(student.id) || [];
        const second = otherMarks.get(student.id) || [];
        const missing = Math.max(0, minimumCount - first.length - second.length);
        let average = weightedAverage([...first, ...second]);
        if (equalPeriods) {
          const a = weightedAverage(first);
          const b = weightedAverage(second);
          average = a == null || b == null ? null : (a + b) / 2;
        }
        if (average == null) missingAverage = true;
        const score = average == null ? null : Number(average.toFixed(2));
        const grade = score == null ? null : [5, 4, 3].find((g) => score >= thresholds[g]) ?? 2;
        return { studentId: student.id, name: `${index + 1}. ${student.fullName || student.name || 'Ученик'}`, score, grade, missing };
      });
      const rows = calculated.map(({ name, score, grade, missing }) => `<tr>
          <th scope="row">${esc(name)}</th>
          <td>${score == null ? '—' : formatAverage(score)}</td>
          <td>${missing > 0
            ? `<span class="teacher-grade-missing">Не хватает ${missing} ${plural(missing, 'оценки', 'оценок', 'оценок')}</span>`
            : `<span class="teacher-grade ${grade == null ? '' : 'g' + grade}">${grade ?? '—'}</span>`}</td>
        </tr>`).join('');
      results.innerHTML = `
        <table>
          <thead><tr><th scope="col">Ученик</th><th scope="col">Ср. балл</th><th scope="col">Предл. оценка</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${equalPeriods && missingAverage ? '<p class="teacher-hint">Для среднего двух четвертей нужны оценки в обеих.</p>' : ''}
        <p class="teacher-hint">Пороги применяются после округления до сотых. Оценки выставляет учитель.</p>`;
      if (saveTotals) {
        const eligible = calculated.filter(({ studentId, missing, grade }) =>
          currentStudents.has(studentId) && missing === 0 && grade != null && !(savedMarks.get(studentId) < 0));
        results.insertAdjacentHTML('beforeend', `<label class="switch-row teacher-total-toggle">
          <span>Авто-выставление (БЕТА!!!!)</span>
          <input type="checkbox" switch class="switch" aria-label="Авто-выставление (БЕТА!!!!)">
        </label>
        <dialog class="teacher-total-dialog" aria-labelledby="teacherTotalTitle">
          <div class="teacher-total-header"><h2 id="teacherTotalTitle">Авто-выставление (БЕТА!!!!)</h2>
            <button type="button" class="teacher-total-close" aria-label="Закрыть">✕</button></div>
          <p class="teacher-hint">${esc([journal.className, journal.subjectGroupName, current?.name].filter(Boolean).join(' · '))}</p>
          <p class="teacher-hint">${demo ? 'Демо: оценки сохраняются только в этом окне.' : 'Экспериментальная функция. Запись в СГО может работать некорректно. Сначала проверьте на одном ученике, затем сверяйте итоговые оценки в СГО.'}</p>
          ${eligible.length ? `<table><thead><tr><th scope="col">Ученик</th><th scope="col">Ср. балл</th><th scope="col">Итоговая</th></tr></thead>
            <tbody>${eligible.map(({ studentId, name, score, grade }) => `<tr>
              <th scope="row">${esc(name)}</th><td>${formatAverage(score)}</td>
              <td><select class="teacher-grade g${grade}" data-student="${studentId}" aria-label="Итоговая оценка ученика ${esc(name)}">
                ${[2, 3, 4, 5].map((value) => `<option value="${value}" ${value === grade ? 'selected' : ''}>${value}</option>`).join('')}
                <option value="">Пропустить</option>
              </select><button type="button" class="teacher-total-single" data-save="${studentId}">Выставить</button><small data-saved>${savedMarks.has(studentId) ? 'Сохранено: ' + esc(String(savedMarks.get(studentId))) : ''}</small></td>
            </tr>`).join('')}</tbody></table>
            <button type="button" class="primary-btn teacher-total-all">Выставить оценки списком</button>` : '<p class="teacher-hint">Нет учеников с рассчитанной итоговой оценкой за выбранный период.</p>'}
          <p class="teacher-hint" role="status" data-save-status></p>
        </dialog>`);
        const toggle = results.querySelector('.teacher-total-toggle input');
        const dialog = results.querySelector('.teacher-total-dialog');
        const close = dialog.querySelector('.teacher-total-close');
        const saveStatus = dialog.querySelector('[data-save-status]');
        toggle.addEventListener('change', () => {
          if (toggle.checked) dialog.showModal();
          else dialog.close();
        });
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => { toggle.checked = false; });
        dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
        async function save(selected) {
          if (saving || !selected.length) return;
          const marks = selected.filter((select) => select.value).map((select) => ({
            studentId: Number(select.dataset.student), mark: Number(select.value),
          }));
          if (!marks.length) { saveStatus.textContent = 'Выберите оценки.'; return; }
          const description = selected.filter((select) => select.value).map((select) =>
            `${select.closest('tr').querySelector('th').textContent.trim()} — ${select.value}`).join('\n');
          if (!window.confirm(`${demo ? 'Демо: сохранить' : 'Выставить в СГО'} за ${current?.name || 'выбранный период'}?\n${description}`)) return;
          saving = true;
          const controls = [...form.elements, toggle, ...dialog.querySelectorAll('button, select')].filter((control) => !control.disabled);
          controls.forEach((control) => { control.disabled = true; });
          saveStatus.textContent = 'Сохраняем…';
          try {
            await saveTotals(marks);
            for (const { studentId, mark } of marks) {
              savedMarks.set(studentId, mark);
              dialog.querySelector(`[data-student="${studentId}"]`).closest('td').querySelector('[data-saved]').textContent = `Сохранено: ${mark}`;
            }
            saveStatus.textContent = `${demo ? 'Демо: сохранено' : 'Подтверждено в СГО'} — ${marks.length}.`;
          } catch (error) {
            saveStatus.textContent = error.message || 'Не удалось сохранить. Проверьте оценки в СГО.';
          } finally {
            controls.forEach((control) => { control.disabled = false; });
            saving = false;
          }
        }
        for (const button of dialog.querySelectorAll('[data-save]')) {
          button.onclick = () => save([button.closest('td').querySelector('select')]);
        }
        const saveAll = dialog.querySelector('.teacher-total-all');
        if (saveAll) saveAll.onclick = () => save([...dialog.querySelectorAll('[data-student]')]);
      }
      status.setAttribute('data-complete', '');
      status.textContent = 'Расчёт готов.';
    } catch (error) {
      if (request === calculation && panel.isConnected) {
        status.textContent = error.message || 'Не удалось загрузить оценки. Попробуйте ещё раз.';
      }
    } finally {
      if (request === calculation) submit.disabled = false;
    }
  });
}
