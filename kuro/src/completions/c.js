import { cppLanguage } from '@codemirror/lang-cpp';
import { languageSnippets, snip } from './shared.js';

// El mismo analizador sirve C y C++.
export default languageSnippets('c', [cppLanguage], [
  snip('main', '#include <stdio.h>\n\nint main() {\n\t${}\n\treturn 0;\n}', 'C/C++'),
  snip('inc', '#include <${1:stdio.h}>${}', 'C/C++'),
  snip('for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${}\n}', 'C/C++'),
  snip('struct', 'struct ${1:name} {\n\t${}\n};', 'C/C++'),
]);
