import { LanguageSupport, StreamLanguage } from '@codemirror/language';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { languageSnippets, snip } from './shared.js';

// Instancia propia: es la que abre los .cs, para poder colgarle los snippets.
export const csharpLanguage = StreamLanguage.define(csharp);
export const csharpSupport = new LanguageSupport(csharpLanguage);

export default languageSnippets('csharp', [csharpLanguage], [
  snip('cw', 'Console.WriteLine(${1});${}', 'C#'),
  snip('main', 'static void Main(string[] args)\n{\n\t${}\n}', 'C#'),
  snip('class', 'class ${1:Name}\n{\n\t${}\n}', 'C#'),
  snip('prop', 'public ${1:int} ${2:Name} { get; set; }${}', 'C#'),
]);
