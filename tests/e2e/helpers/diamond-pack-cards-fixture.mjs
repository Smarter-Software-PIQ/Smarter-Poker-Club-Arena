import { build } from 'esbuild';

/** The real top-up window and Diamond Vault with their own styles. Only the account and session are replaced. */
export async function diamondPackCardsFixture() {
  const stubs = {
    useAuthUser: `export const useAuthUser=()=>({user:{id:'11111111-2222-4333-8444-555555555555'},isHydrating:false});`,
    errorReporter: `export const reportError=(e)=>console.error(e);export const captureClientError=reportError;`,
    supabase: `export const supabase={auth:{getSession:async()=>({data:{session:null},error:null})}};`,
  };
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import {createRoot} from 'react-dom/client';
      import {MemoryRouter} from 'react-router-dom';
      import './src/styles/club-engine.css';
      import './src/styles/metallic-popups.css';
      import {ToastProvider} from './src/components/common/Toast';
      import DiamondTopUpModal from './src/components/vip/DiamondTopUpModal';
      import DiamondsTab from './src/pages/marketplace/DiamondsTab';
      const id='11111111-2222-4333-8444-555555555555';
      const {view,packs}=window.fixtureCards;
      createRoot(document.getElementById('root')).render(<MemoryRouter><ToastProvider>{view==='vault'
        ?<DiamondsTab clubId={id} userId={id} wallet={{loaded:true,diamonds:12500}} packages={packs} catalogVerified refreshCatalogForPurchase={async()=>({})}/>
        :<DiamondTopUpModal isOpen onClose={()=>{}}/>}</ToastProvider></MemoryRouter>);`,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outdir: process.env.TMPDIR || process.cwd(),
    format: 'iife',
    loader: { '.png': 'dataurl', '.webp': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl' },
    define: {
      'import.meta.env': '{"DEV":false,"BASE_URL":"/","VITE_NATIVE":"0"}',
      'import.meta.glob': 'fixtureGlob',
    },
    banner: { js: 'var fixtureGlob=()=>({});' },
    external: ['/assets/*', '/fonts/*', '/images/*', 'https://*'],
    plugins: [
      {
        name: 'local-account',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            const key = args.path.split('/').pop();
            if (Object.hasOwn(stubs, key)) return { path: key, namespace: 'fixture' };
          });
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
            contents: stubs[path],
            loader: 'tsx',
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
    logLevel: 'silent',
  });
  return {
    javascript: result.outputFiles.find((f) => f.path.endsWith('.js')).text,
    css: result.outputFiles.find((f) => f.path.endsWith('.css'))?.text || '',
  };
}
