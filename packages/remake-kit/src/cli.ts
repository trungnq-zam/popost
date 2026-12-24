import { defaultIo, main } from './main';

main(process.argv.slice(2), defaultIo()).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`rk: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
