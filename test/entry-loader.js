// Subprocess-only entry test: no provider, real workspace, resident directory or Electron process is accessed.
const trace = `import {appendFileSync} from 'node:fs';
const record=value=>appendFileSync(process.env.ORDO_ENTRY_TRACE,JSON.stringify(value)+'\\n');`;

export async function load(url, context, nextLoad) {
  let source;
  if (url === 'node:child_process') source = `${trace}
    export function spawn(file,args,options){record({kind:'spawn',file,args,detached:options.detached,
      windowsHide:options.windowsHide,stdio:options.stdio,electronRunAsNode:Object.hasOwn(options.env,'ELECTRON_RUN_AS_NODE')});
      return {on(){return this},unref(){record({kind:'unref'})}};}`;
  else if (url.endsWith('/src/web/resident.js')) source = `${trace}
    export async function openResidentDesktop(module){record({kind:'browser',module:module??null});return process.env.ORDO_ENTRY_AVAILABLE==='1'}
    export async function attachIfEnabled(module){record({kind:'attach',module:module??null});return process.env.ORDO_ENTRY_AVAILABLE==='1'}`;
  else if (url.endsWith('/src/web/cli.js')) source = `${trace}
    export async function runWeb(args,resident,options){record({kind:'web',args,browser:options.browser})}`;
  else if (url.endsWith('/src/tui/cli.js')) source = `${trace}
    export async function runTuiCommand(args){record({kind:'tui',args})}`;
  else if (url.includes('/src/core/') || url.endsWith('/src/tui/presenter.js')) {
    throw Error('Entry fixture refused an unexpected real workspace dependency: ' + url);
  }
  return source === undefined ? nextLoad(url, context) : { format: 'module', shortCircuit: true, source };
}
