const CHECK_COMMAND = /\b(?:npm (?:run [\w:-]+|test)|pnpm (?:run [\w:-]+|test)|yarn (?:run [\w:-]+|test)|npx [\w@/-]+|pytest|node --test|tsc --noEmit)\b/g;
const FILE_PATH = /(?:^|[\s`(])([.\w@-]+(?:\/[.\w@\[\]()-]+)+\.[\w]+)(?=$|[\s`),:])/g;

export function approvedPlanSteps(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const lists = lines.map((line) => line.match(/^\s*(?:[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)(\S.*)$/i)?.[1]).filter(Boolean);
  const headings = lines.map((line) => line.match(/^#{2,6}\s+(\S.*)$/)?.[1]).filter(Boolean);
  return (lists.length ? lists : headings).slice(0, 50).map((line, index) => ({
    id: index + 1,
    label: line.replace(/\*\*/g, '').slice(0, 650),
    commands: [...line.matchAll(CHECK_COMMAND)].map((match) => match[0]),
    files: [...line.matchAll(FILE_PATH)].map((match) => match[1].replace(/^\.\//, '')),
    state: 'pending',
    evidence: '',
  }));
}

export function updatePlanSteps(steps, observation, files = []) {
  const changed = new Set(files);
  return steps.map((step) => {
    const commandMatch = step.commands.length === 1 && /(?:провер|тест|запуст|сборк)|\b(?:test|check|build|lint)/iu.test(step.label) &&
      observation.test && (observation.command.trim() === step.commands[0]);
    const fileMatch = step.files.some((file) => observation.file === file || observation.file.endsWith('/' + file));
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
