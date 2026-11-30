import {readFile, writeFile} from 'node:fs/promises';

const file = name => new URL(name, import.meta.url);
const read = name => readFile(file(name), 'utf8');
const [html, css, engine, worker, studio, example, still] = await Promise.all([
  read('index.html'), read('studio.css'), read('painting.js'), read('worker.js'), read('studio.js'),
  readFile(file('appledore.jpg')), readFile(file('appledore-study.webp')),
]);

function replace(source, pattern, value) {
  if (!pattern.test(source)) throw new Error('Cannot build preview: ' + pattern);
  return source.replace(pattern, () => value);
}

const dropImport = source => replace(source, /^import [^\n]+\n/, '');
const painting = engine.replace(/^export /gm, '');
const workerScript = painting + '\n' + dropImport(worker);
let app = dropImport(studio);
app = replace(app, /^const exampleImage = [^\n]+/m, 'const exampleImage = ' + JSON.stringify('data:image/jpeg;base64,' + example.toString('base64')) + ';');
app = replace(app, /^const createPaintingWorker = [^\n]+/m, `const createPaintingWorker = () => {
  const source = URL.createObjectURL(new Blob([${JSON.stringify(workerScript)}], {type: 'text/javascript'}));
  try { return new Worker(source); } finally { URL.revokeObjectURL(source); }
};`);

let preview = replace(html, /\s*<script id="local-preview">[^\n]*<\/script>/, '');
preview = replace(preview, /<link rel="stylesheet" href="studio\.css">/, '<style>\n' + css + '\n</style>');
preview = replace(preview, /\n\s*<script type="module" src="studio\.js(?:\?[^"\s]+)?"><\/script>/, '');
preview = replace(preview, /src="appledore-study\.webp"/, 'src="data:image/webp;base64,' + still.toString('base64') + '"');
preview = replace(preview, /class="wordmark" href="\.\/"/, 'class="wordmark" href="#title"');
const scripts = (painting + '\n' + app).replace(/<\/script/gi, '<\\/script');
preview = replace(preview, /<\/body>/, '<script>\n' + scripts + '\n</script>\n</body>');
await writeFile(file('preview.html'), preview);
