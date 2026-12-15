import { rustLanguage } from '@codemirror/lang-rust';
import { languageSnippets, snip } from './shared.js';

export default languageSnippets('rust', [rustLanguage], [
  snip('main', 'fn main() {\n\t${}\n}', 'Rust'),
  snip('fn', 'fn ${1:name}(${2}) {\n\t${}\n}', 'Rust'),
  snip('test', '#[test]\nfn ${1:name}() {\n\t${}\n}', 'Rust'),
  snip('struct', 'struct ${1:Name} {\n\t${}\n}', 'Rust'),
  snip('impl', 'impl ${1:Type} {\n\t${}\n}', 'Rust'),
  snip('match', 'match ${1:value} {\n\t${2:_} => ${},\n}', 'Rust'),
  snip('println!', 'println!("${1}");${}', 'Rust'),
]);
