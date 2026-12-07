import 'dotenv/config';
import { seed, requireUrl } from './db-tools';

seed(requireUrl())
  .then(() => console.log('seed: done'))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
