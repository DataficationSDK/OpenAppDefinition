/**
 * The entry of the code worker thread. It answers the web package's worker
 * protocol with the web package's own `serve`, loading the sandbox runner,
 * which finds its engine binary itself in Node.
 */
import { parentPort } from 'node:worker_threads';
import { createCodeRunner } from '@openappdefinition/sandbox';
import { serve } from '@openappdefinition/web/worker';

const port = parentPort;
if (port !== null) {
  serve(
    {
      postMessage: (message: unknown) => port.postMessage(message),
      addEventListener: (_type: 'message', listener: (event: { data: unknown }) => void) => {
        port.on('message', (data: unknown) => listener({ data }));
      },
    },
    (init) => createCodeRunner(init.maxLimits === undefined ? {} : { maxLimits: init.maxLimits }),
  );
}
