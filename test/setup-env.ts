import 'dotenv/config';

// The app under test always talks to the dedicated test database.
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set (copy .env.example to .env)');
process.env.DATABASE_URL = url;
