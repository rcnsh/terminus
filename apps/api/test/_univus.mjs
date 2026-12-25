import { installGlobals, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { PLAY_URL } from '../src/feeds/appversion.ts';

export const OLD = 'univus_android_2.59.2_140';

export const playPage = (v) =>
  `<script>AF_initDataCallback({data:[["review",null,"2.58.1",null],[[["${v}"]],[[[35]],[[[23,"6.0"]]]]]]})</script>`;

export const refused10009 = () => Response.json({ code: '10009', msg: 'We have a new release of uNivUS', data: null });

export function world({ mint = () => undefined, proxy = () => undefined, play = '2.60.0' } = {}) {
  const hits = { play: 0, mint: 0, proxy: 0 };
  const nus = makeFetch();
  const fetchImpl = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url === PLAY_URL) {
      hits.play++;
      return new Response(playPage(play));
    }
    const { version } = JSON.parse(init.body ?? '{}');
    if (url.includes('get-access-token')) {
      hits.mint++;
      return mint(version) ?? nus(input, init);
    }
    if (url.includes('bus-proxy')) {
      hits.proxy++;
      return proxy(version) ?? (version === OLD ? refused10009() : nus(input, init));
    }
    return new Response('unexpected ' + url, { status: 599 });
  };
  installGlobals(fetchImpl);
  return { env: { ...makeEnv(makeKV()), NEXTBUS_APP_VERSION: OLD }, hits };
}
