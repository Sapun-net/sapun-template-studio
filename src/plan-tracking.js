const CHECK_COMMAND = /\b(?:npm (?:run [\w:-]+|test)|pnpm (?:run [\w:-]+|test)|yarn (?:run [\w:-]+|test)|npx [\w@/-]+|pytest|node --test|tsc --noEmit)\b/g;
const FILE_PATH = /(?:^|[\s`(])([.\w@-]+(?:\/[.\w@\[\]()-]+)+\.[\w]+)(?=$|[\s`),:])/g;

const LIST_ITEM = /^(\s*)(?:[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)(\S.*)$/i;
const MARKDOWN_HEADING = /^#{1,6}\s+(\S.*)$/;
const NUMBERED_SUBSECTION = /^\s*\d+(?:\.\d+)+\.?\s+(\S.*)$/;
const CRITERION_SECTION = /acceptance|приёмк|критери|принят/iu;
const CONSTRAINT_SECTION = /границ|огранич|не будет|риск|не измен|запрещ/iu;

function planKind(section) {
  if (/^цель/iu.test(section)) return 'task';
  if (CRITERION_SECTION.test(section)) return 'criterion';
  if (CONSTRAINT_SECTION.test(section)) return 'constraint';
  return 'task';
}

/**
 * Structured view of the approved plan. Every list line and heading of the
 * approved text is kept, in order, with nesting and its section. Only items that
 * name a file or a check command can ever be marked by Studio; everything else
 * stays "manual" until the owner verifies it.
 */
export function approvedPlanSteps(markdown) {
  const steps = [];
  let section = '';
  String(markdown || '').split(/\r?\n/).forEach((raw, index) => {
    const text = raw.replace(/\*\*/g, '');
    if (!text.trim()) return;
    const heading = text.match(MARKDOWN_HEADING)?.[1] || text.match(NUMBERED_SUBSECTION)?.[1];
    const list = text.match(LIST_ITEM);
    const topTitle = list && !list[1] && /^\d+[.)]\s/.test(text) && list[2].length <= 60 && !/[`.:;]$/.test(list[2]) && !/`/.test(list[2]);
    const colonTitle = !list && !heading && text.length <= 140 && /:\s*$/.test(text) ? text.trim().replace(/:\s*$/, '') : '';
    if (heading || topTitle || colonTitle) {
      section = (heading || (topTitle ? list[2] : colonTitle)).trim();
      if (colonTitle) return; // a lead-in line, not a plan item
      steps.push({ id: steps.length + 1, line: index + 1, kind: 'heading', level: 0, section, label: section.slice(0, 2000),
        commands: [], files: [], state: 'none', evidence: '' });
      return;
    }
    if (!list) return;
    const label = list[2].trim().slice(0, 2000);
    const commands = [...label.matchAll(CHECK_COMMAND)].map((match) => match[0]);
    const files = [...label.matchAll(FILE_PATH)].map((match) => match[1].replace(/^\.\//, ''));
    steps.push({ id: steps.length + 1, line: index + 1, kind: planKind(section), level: Math.min(4, Math.floor(list[1].length / 2)),
      section, label, commands, files, state: commands.length || files.length ? 'pending' : 'manual', evidence: '' });
  });
  return steps;
}

export function updatePlanSteps(steps, observation, files = []) {
  const changed = new Set(files);
  return steps.map((step) => {
    if (step.kind === 'heading' || step.state === 'manual') return step;
    const commandMatch = step.commands.length === 1 && /(?:провер|тест|запуст|сборк)|\b(?:test|check|build|lint)/iu.test(step.label) &&
      observation.test && (observation.command.trim() === step.commands[0]);
    const fileMatch = step.kind !== 'criterion' && step.files.some((file) => observation.file === file || observation.file.endsWith('/' + file));
    if (!commandMatch && !fileMatch) return step;
    if (!observation.result) {
      return step.state === 'done' ? step : { ...step, state: 'current' };
    }
    if (observation.result === 'error') {
      return { ...step, state: 'error', evidence: 'Инструмент сообщил об ошибке.' };
    }
    if (commandMatch && observation.result === 'ok') {
      return { ...step, state: 'done', evidence: 'Указанная проверка вернула код 0.' };
    }
    if (fileMatch && step.files.every((file) => changed.has(file)) && step.state !== 'done') {
      // A changed file is evidence of implementation work, not proof of acceptance.
      return { ...step, state: 'attention', evidence: 'Изменения файла подтверждены. Требуется проверка результата.' };
    }
    return step.state === 'done' ? step : { ...step, state: 'attention', evidence: 'Есть результат инструмента. Нужна проверка пункта.' };
  });
}
