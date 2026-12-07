import 'dotenv/config';
import { reset, requireUrl } from './db-tools';

reset(requireUrl())
  .then(() => console.log('reset: done'))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
