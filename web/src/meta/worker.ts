import { readExports, type MetaResult } from './parse';

// The Meta file is read here, off the main thread. This worker gets File handles and answers with a list.
// It has no way to send anything: no request API is used in this folder, and tests/hosts.test.ts keeps it so.

const reply = (m: { ready: true } | { id: number; result: MetaResult }) => (postMessage as (m: unknown) => void)(m);

addEventListener('message', (ev: MessageEvent<{ id: number; files: Blob[] }>) => {
  const { id, files } = ev.data;
  void readExports(files).then((result) => reply({ id, result }));
});

reply({ ready: true });
