import 'dotenv/config';
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { createApp } from './app.js';

const serverPublicKey = process.env.DB_SERVER_PUBLIC_KEY_PATH ? readFileSync(process.env.DB_SERVER_PUBLIC_KEY_PATH, 'utf8') : undefined;
const db = mysql.createPool({ ...(process.env.DB_SOCKET_PATH ? { socketPath: process.env.DB_SOCKET_PATH } : {}), host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, waitForConnections: true, connectionLimit: Number(process.env.DB_POOL_SIZE || 10), supportBigNumbers: true, bigNumberStrings: true, ...(serverPublicKey !== undefined && { serverPublicKey }) });
const app = createApp({ db, jwtSecret: process.env.JWT_SECRET, corsOrigin: process.env.CORS_ORIGIN || false });
app.listen(Number(process.env.PORT || 5000), () => console.log(`Matjari API running on port ${process.env.PORT || 5000}`));
