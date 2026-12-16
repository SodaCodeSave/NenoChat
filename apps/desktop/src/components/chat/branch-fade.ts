/** Animate only an already rendered candidate after an explicit switch. */
export function fadeVisibleBranch(container: HTMLElement | null, id: string, reduced: boolean): void {
  if (!container || reduced) return
  const row = Array.from(container.querySelectorAll<HTMLElement>('[data-message-id]')).find(el => el.dataset.messageId === id)
  const content = row?.querySelector<HTMLElement>('[data-message-content]')
  if (!content) return
  content.classList.remove('animate-fade-in')
  void content.offsetWidth
  content.classList.add('animate-fade-in')
  window.setTimeout(() => content.classList.remove('animate-fade-in'), 160)
}
