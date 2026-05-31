const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

type ThemeOptions = {
  color?: boolean;
};

function shouldUseColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.ASDF_SCRIPTED_ANSWERS) return false;
  if (process.env.ASDF_FORCE_COLOR === '1') return true;
  return Boolean(process.stdout.isTTY);
}

function paint(enabled: boolean, code: string, value: string): string {
  if (!enabled) return value;
  return `\x1b[${code}m${value}\x1b[0m`;
}

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '');
}

export function createTheme(options: ThemeOptions = {}) {
  const color = options.color ?? shouldUseColor();

  const cyan = (value: string) => paint(color, '36', value);
  const green = (value: string) => paint(color, '32', value);
  const yellow = (value: string) => paint(color, '33', value);
  const dim = (value: string) => paint(color, '2', value);
  const bold = (value: string) => paint(color, '1', value);

  return {
    banner(title: string): string {
      return color ? bold(cyan(`== ${title} ==`)) : `== ${title} ==`;
    },
    question(index: number, total: number, question: string): string {
      const label = `[${index}/${total}]`;
      return `${color ? cyan(label) : label} ${bold(question)}`;
    },
    followUpRound(round: number): string {
      return color ? bold(yellow(`Round ${round}: follow-up questions`)) : `Round ${round}: follow-up questions`;
    },
    promptMarker(): string {
      return color ? `${green('>')} ` : '> ';
    },
    success(message: string): string {
      return `${green('[ok]')} ${message}`;
    },
    warning(message: string): string {
      return `${yellow('[!]')} ${message}`;
    },
    bullet(message: string): string {
      return `${yellow('-')} ${message}`;
    },
    path(value: string): string {
      return color ? cyan(value) : value;
    },
    dim,
  };
}

export type Theme = ReturnType<typeof createTheme>;
