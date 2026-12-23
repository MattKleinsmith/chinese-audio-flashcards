// screen.js — the height that is really visible in the iOS home-screen app.
//
// iOS 26 can give an installed web app a wrong page height (innerHeight, dvh and the box that
// position: fixed uses), which put the study buttons below the bottom of the screen. The size of
// the physical screen is always right, so it caps the study screen: see --app-max in app.css.

/** Pure: most height the app can have, in px. topInset is env(safe-area-inset-top): when it is 0,
 *  the page starts under the status bar, which is about 54 px on phones with a notch or island. */
export function maxAppHeight(screenHeight, topInset) {
  if (topInset > 0) return screenHeight;
  return screenHeight - (screenHeight >= 800 ? 54 : 20);
}

const standalone = () => document.documentElement.classList.contains('standalone');
const inset = (side) => {
  const el = document.body.appendChild(document.createElement('div'));
  el.style.cssText = `position:fixed;visibility:hidden;width:0;height:env(safe-area-inset-${side})`;
  const v = el.getBoundingClientRect().height;
  el.remove();
  return v;
};

function apply() {
  const portrait = window.innerWidth <= window.screen.width + 10; // iOS reports screen sizes for portrait only
  const root = document.documentElement.style;
  if (standalone() && portrait) root.setProperty('--app-max', `${maxAppHeight(window.screen.height, inset('top'))}px`);
  else root.removeProperty('--app-max');
}

export function installScreenFit() {
  apply();
  for (const ev of ['resize', 'orientationchange', 'pageshow']) window.addEventListener(ev, apply);
}

/** One line for Settings → About, to diagnose layout problems from a screenshot. */
export function screenReport() {
  const probe = document.body.appendChild(document.createElement('div'));
  probe.style.cssText = 'position:fixed;visibility:hidden;top:0;bottom:0;width:0';
  const fixed = Math.round(probe.getBoundingClientRect().height);
  probe.style.cssText = 'position:absolute;visibility:hidden;width:0;height:100dvh';
  const dvh = Math.round(probe.getBoundingClientRect().height);
  probe.remove();
  const v = window.visualViewport;
  return [`screen ${window.screen.width}×${window.screen.height}`, `page ${window.innerWidth}×${window.innerHeight}`, `dvh ${dvh}`, `fixed ${fixed}`,
    v ? `view ${Math.round(v.width)}×${Math.round(v.height)} ×${v.scale.toFixed(3)} +${Math.round(v.offsetTop)}` : '',
    `insets ${inset('top')}/${inset('bottom')}`, `cap ${document.documentElement.style.getPropertyValue('--app-max') || 'none'}`].filter(Boolean).join(' · ');
}
