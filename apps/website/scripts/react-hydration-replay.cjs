/**
 * Webpack loader for the browser build of react-dom that Next.js 15.5 carries
 * (next/dist/compiled/react-dom, 19.2.0-canary-0bdb9206-20250818): a backport of two of React's own
 * fixes, as they are in React 19.3 and in the react-dom of Next.js 16.2 and later.
 *
 * Any element can have a child that is still on its way in the page's RSC data: the server splits a
 * page into rows by size. When the row arrives while hydration waits for it, React starts the parent
 * element, say a <div>, a second time, and gets two things wrong:
 *
 * 1. Its place in the server's HTML has already moved to the first child. The <div> is compared with
 *    its own child, React reports error #418 and renders the whole page again in the browser.
 *    The fix puts the place back on the element.
 * 2. The mark that it is one of several children (Forked, 0x100000) is cleared, so every useId below
 *    it differs from the server's and aria-controls and the like point nowhere. The fix keeps the mark.
 *
 * The build stops when the code to patch is not there, and the test beside this file fails. After an
 * update of Next.js, look whether its react-dom has the fixes (replaySuspendedUnitOfWork mentions
 * hydrationParentFiber, the mask in resetWorkInProgress has the bit 0x100000); if it does, delete this
 * file, its test and its rule in next.config.mjs.
 */
const REPLAY = /(case 5:\s*resetHooksOnUnwind\((\w+)\);)(\s*default:\s*unwindInterruptedWork\(current, \2\))/g;

const RESTORE = (fiber) => `
      if (${fiber} === hydrationParentFiber) {
        if (isHydrating) {
          popToNextHostParent(${fiber});
          if (null != ${fiber}.stateNode) nextHydratableInstance = ${fiber}.stateNode;
        } else {
          popToNextHostParent(${fiber});
          isHydrating = !0;
        }
      }`;

const FORKED = 0x100000;
const RESET_MASK = /(function resetWorkInProgress\(workInProgress, renderLanes\) \{\s*workInProgress\.flags &= )(65011714);/g;

function replaceOnce(source, pattern, replacement) {
  let found = 0;
  const patched = source.replace(pattern, (...match) => {
    found += 1;
    return replacement(...match);
  });
  if (found !== 1) {
    throw new Error(`scripts/react-hydration-replay.cjs: expected one place in react-dom-client for ${pattern}, found ${found}. Read the comment at the top of that file.`);
  }
  return patched;
}

function patch(source) {
  const placed = replaceOnce(source, REPLAY, (_, reset, fiber, rest) => reset + RESTORE(fiber) + rest);
  return replaceOnce(placed, RESET_MASK, (_, before, mask) => `${before}${Number(mask) | FORKED};`);
}

module.exports = function reactHydrationReplayLoader(source) {
  return patch(source);
};
module.exports.patch = patch;
