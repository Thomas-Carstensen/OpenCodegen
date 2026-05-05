import chalk from 'chalk';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const INTERVAL_MS = 80;

export interface Spinner {
  succeed(message?: string): void;
  fail(message?: string): void;
  update(text: string): void;
  stop(): void;
}

const isTTY = (): boolean => process.stdout.isTTY === true;

const hideCursor = (): void => {
  process.stdout.write('\x1b[?25l');
};

const showCursor = (): void => {
  process.stdout.write('\x1b[?25h');
};

const clearLine = (): void => {
  process.stdout.write('\x1b[2K\r');
};

export const startSpinner = (text: string): Spinner => {
  const tty = isTTY();

  if (!tty) {
    process.stdout.write(`${text}...\n`);

    return {
      succeed(message?: string) {
        process.stdout.write(`${chalk.green('✓')} ${message ?? text}\n`);
      },
      fail(message?: string) {
        process.stdout.write(`${chalk.red('✗')} ${message ?? text}\n`);
      },
      update(nextText: string) {
        text = nextText;
      },
      stop() {},
    };
  }

  hideCursor();

  let frame = 0;
  let current = text;

  const render = (): void => {
    clearLine();
    process.stdout.write(`${chalk.cyan(FRAMES[frame])} ${current}`);
    frame = (frame + 1) % FRAMES.length;
  };

  render();
  const timer = setInterval(render, INTERVAL_MS);

  const stop = (): void => {
    clearInterval(timer);
    clearLine();
    showCursor();
  };

  const sigintHandler = (): void => {
    stop();
    process.exit(130);
  };
  process.once('SIGINT', sigintHandler);

  const cleanup = (): void => {
    process.removeListener('SIGINT', sigintHandler);
  };

  return {
    succeed(message?: string) {
      stop();
      cleanup();
      process.stdout.write(`${chalk.green('✓')} ${message ?? current}\n`);
    },
    fail(message?: string) {
      stop();
      cleanup();
      process.stdout.write(`${chalk.red('✗')} ${message ?? current}\n`);
    },
    update(nextText: string) {
      current = nextText;
    },
    stop() {
      stop();
      cleanup();
    },
  };
};
