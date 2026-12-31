const path = require('node:path');
const ts = require('typescript');

// tsc leaves deleted modules behind in main/. Only ship outputs of the current production project.
function mainFiles() {
  const root = path.resolve(__dirname, '..');
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.main.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => { throw Error(String(error.messageText)); }
  });
  if (!config || config.errors.length) throw Error('Invalid tsconfig.main.json');
  const files = config.fileNames.flatMap(file => ts.getOutputFileNames(config, file, !ts.sys.useCaseSensitiveFileNames))
    .filter(file => file.endsWith('.js'))
    .map(file => path.relative(root, file).split(path.sep).join('/'));
  if (!files.includes('main/index.js') || files.some(file => !file.startsWith('main/'))) throw Error('Invalid main output');
  return files;
}

module.exports = async ({ packager }) => {
  await require('./verify-native.cjs')();
  const filters = packager.config.files[0].filter;
  if (!filters.includes('main/index.js')) filters.unshift(...mainFiles());
};
module.exports.mainFiles = mainFiles;
