'use strict';
// The <head> script behind the time zone fallback. Its own entry, because it carries the zone table
// and only the server-side layout needs it.
//
// INVARIANT: the script can never cause a reload loop. It stops when the hint cookie exists, and it
// reloads only after reading back the cookie it has just written. So after one run in a browser
// session either the cookie exists (the script never gets that far again) or it did not stick (the
// script never reloads). Two things keep this true: nothing may be moved ahead of the cookie check or
// between the read-back and the reload, and no server may delete the cookie (see README.md).

const { ZONE_HINT_COOKIE } = require('./index.cjs');
const { zoneLocalesFor } = require('./zone-locales.cjs');

/**
 * The script source for one surface, without a <script> tag: ES5 syntax, no external references.
 * Empty when no enabled language can be reached through a time zone (only `en`, for example).
 *
 * The zone lookup and the cookie domain rule are written out here instead of inlined with
 * String(fn), since a bundler may rewrite those functions. The tests hold them equal to
 * lookupZoneLocale() and cookieDomain().
 */
function zoneHintScript({ enabled }) {
  const table = zoneLocalesFor(enabled);
  if (Object.keys(table).length === 0) return '';
  return [
    '(function(){try{',
    `var d=document,n=navigator,l=location,h=l.hostname,z='',r='-',t=${JSON.stringify(table)},v,k,g,i,j,c;`,
    // Hard stops: the server chose a language, the hint was already looked up, cookies are off.
    `if(d.documentElement.getAttribute('data-locale-source')!=='default'||/(^|;\\s*)${ZONE_HINT_COOKIE}=/.test(d.cookie)||n.cookieEnabled===false)return;`,
    "try{z=Intl.DateTimeFormat().resolvedOptions().timeZone||''}catch(e){}",
    // lookupZoneLocale()
    "i=z.indexOf('/')+1;",
    "for(k in t){g=t[k].split(' ');for(j=0;j<g.length;j++){c=g[j].indexOf('/')+1;",
    "if(g[j].slice(0,c)===z.slice(0,i)&&g[j].slice(c).split(',').indexOf(z.slice(i))>=0)r=k}}",
    // A Traditional Chinese reader in a mainland time zone is not offered Simplified Chinese.
    ...(table['zh-Hans']
      ? ["if(r==='zh-Hans'&&/\\bzh[-_](tw|hk|mo)\\b|[-_]hant\\b/i.test([].concat(n.languages||[],n.language||[]).join()))r='-';"]
      : []),
    `v='${ZONE_HINT_COOKIE}='+r;`,
    // A session cookie; the domain follows cookieDomain().
    "d.cookie=v+'; Path=/; SameSite=Lax'",
    "+(h.indexOf('.')<0||/:|^\\d+(\\.\\d+){3}$/.test(h)?'':'; Domain=.'+h.split('.').slice(-2).join('.'))",
    "+(l.protocol==='https:'?'; Secure':'');",
    // Only a cookie that really was stored may lead to the reload.
    "if(r!=='-'&&('; '+d.cookie+';').indexOf('; '+v+';')>=0)l.reload()",
    '}catch(e){}})()',
  ].join('');
}

module.exports = { zoneHintScript };
