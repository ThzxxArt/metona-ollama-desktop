/**
 * Lightbox - 图片预览组件
 */

import { openModal, closeModal } from './modal.js';

let lightboxEl: HTMLElement, lightboxImg: HTMLImageElement;

export function initLightbox(): void {
  lightboxEl = document.querySelector('#lightbox')!;
  lightboxImg = document.querySelector('#lightboxImg')!;

  lightboxEl.addEventListener('click', (e) => {
    if (e.target === lightboxEl) closeLightbox();
  });
  document.querySelector('#lightboxClose')!.addEventListener('click', closeLightbox);

  document.querySelector('#messagesContainer')?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if ((target as HTMLImageElement).dataset.lightbox === 'true') {
      openLightbox((target as HTMLImageElement).src, target);
    }
  });
}

export function openLightbox(src: string, trigger?: HTMLElement | null): void {
  lightboxImg.src = src;
  openModal(lightboxEl, trigger ?? null, { initialFocus: document.querySelector('#lightboxClose') });
}

export function closeLightbox(): void {
  closeModal(lightboxEl);
  lightboxImg.src = '';
}
