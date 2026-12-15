import { MariaSQL, MSSQL, MySQL, PLSQL, PostgreSQL, SQLite, StandardSQL, sql } from '@codemirror/lang-sql';
import { languageSnippets, snip } from './shared.js';

const dialects = [StandardSQL, MySQL, MariaSQL, MSSQL, PostgreSQL, SQLite, PLSQL];

export default [
  sql().support,
  languageSnippets('sql', dialects.map((dialect) => dialect.language), [
    snip('sel', 'SELECT ${1:*}\nFROM ${2:table}\nWHERE ${3:condition};${}', 'SQL'),
    snip('ins', 'INSERT INTO ${1:table} (${2:columns})\nVALUES (${3:values});${}', 'SQL'),
    snip('upd', 'UPDATE ${1:table}\nSET ${2:column} = ${3:value}\nWHERE ${4:condition};${}', 'SQL'),
    snip('crt', 'CREATE TABLE ${1:name} (\n\t${2:id} INTEGER PRIMARY KEY${}\n);', 'SQL'),
  ]),
];
