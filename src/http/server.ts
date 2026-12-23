import { createApp } from './app.js';
import {
  getPersistedReconciliation,
  reconcileAndPersist,
} from '../services/reconciliation-service.js';

function serverPort(input: string | undefined): number {
  const port = input === undefined ? 3000 : Number(input);

  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer from 1 through 65535');
  }

  return port;
}

const port = serverPort(process.env.PORT);
const app = createApp({ reconcileAndPersist, getPersistedReconciliation });

app.listen(port, '127.0.0.1', () => {
  console.log(`SettleCheck listening on 127.0.0.1:${port}`);
});
