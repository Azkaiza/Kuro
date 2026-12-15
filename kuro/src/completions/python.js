import { python, pythonLanguage } from '@codemirror/lang-python';
import { languageSnippets, snip } from './shared.js';

export default [
  python().support,
  languageSnippets('python', [pythonLanguage], [
    snip('main', "if __name__ == '__main__':\n\t${}", 'Python'),
    snip('def', 'def ${1:name}(${2}):\n\t${3:pass}', 'Python'),
    snip('class', 'class ${1:Name}:\n\tdef __init__(self${2}):\n\t\t${3:pass}', 'Python'),
    snip('print', 'print(${1})${}', 'Python'),
  ]),
];
