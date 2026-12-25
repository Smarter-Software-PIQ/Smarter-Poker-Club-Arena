// A long name or additional readings can make any individual card taller.
// Place the leading edge inside player 11 using its actual mounted position.
export function scrollToEleventhPlayer(node: HTMLElement) {
  const target = node.querySelector<HTMLElement>('[role="listitem"][aria-posinset="11"]');
  if (!target) throw new Error('The roster did not mount the eleventh player');
  const top =
    target.getBoundingClientRect().top - node.getBoundingClientRect().top - node.clientTop;
  node.scrollTop = Math.ceil(node.scrollTop + top);
  node.dispatchEvent(new Event('scroll'));
}
