#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { verifyPassword } from '../portal/src/rbac.js';
import { portalPostgresDatabase } from '../portal/src/postgres.js';
import { postgresUrlFor } from '../shared/db/postgres/config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const password = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
if (!password) throw new Error('Provide the password on stdin');
const url = postgresUrlFor('identity');
let snapshot;
if (url) {
    const db = portalPostgresDatabase(url);
    try {
        const { rows } = await db.query('SELECT payload FROM navigation.rbac_snapshot WHERE id = 1');
        snapshot = rows[0]?.payload;
    } finally {
        await db.close();
    }
} else {
    const require = createRequire(path.join(root, 'portal/package.json'));
    const Database = require('better-sqlite3');
    const db = new Database(path.join(root, 'data/navigation.db'), { readonly: true, fileMustExist: true });
    try {
        snapshot = db.prepare('SELECT payload FROM rbac_snapshot WHERE id = 1').get()?.payload;
    } finally {
        db.close();
    }
}
const rbac = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot;
const config = JSON.parse(fs.readFileSync(path.join(root, 'portal/config.json'), 'utf8'));
const admin = rbac?.users.find(user => user.username === (config.auth?.username || 'admin'));
console.log('db match', verifyPassword(password, admin));
console.log('config password match', config.auth?.password === password);
