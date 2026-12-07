import 'dotenv/config';
import { migrate, requireUrl } from './db-tools';

migrate(requireUrl())
  .then(() => console.log('migrate: done'))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
