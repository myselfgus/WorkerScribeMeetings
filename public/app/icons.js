// Solar Line Duotone icons with NovoCOR iris gradient
// Crédito: Ícones: Solar, por 480 Design (CC BY 4.0)

let iconCounter = 0;

// Gerado de @iconify-json/solar (Solar Line Duotone, 480 Design, CC BY 4.0) por scripts/gen-icons.cjs.
const ICON_BODIES = {
  "users-group-rounded": "<circle cx=\"9\" cy=\"6\" r=\"4\"/><path d=\"M12.5837 4.22144C13.13 3.48059 14.0088 3 14.9999 3C16.6568 3 17.9999 4.34315 17.9999 6C17.9999 7.65685 16.6568 9 14.9999 9C14.0088 9 13.13 8.51941 12.5837 7.77856\" opacity=\".5\"/><ellipse cx=\"9\" cy=\"17\" rx=\"7\" ry=\"4\"/><path d=\"M18 14C19.7542 14.3847 21 15.3589 21 16.5C21 17.5293 19.9863 18.4229 18.5 18.8704\" opacity=\".5\"/>",
  "microphone": "<path d=\"M7 8C7 5.23858 9.23858 3 12 3C14.7614 3 17 5.23858 17 8V11C17 13.7614 14.7614 16 12 16C9.23858 16 7 13.7614 7 11V8Z\"/><path d=\"M13 8L17 8\" opacity=\".5\"/><path d=\"M13 11L17 11\" opacity=\".5\"/><path d=\"M20 10V11C20 15.4183 16.4183 19 12 19M4 10V11C4 15.4183 7.58172 19 12 19M12 19V22\" opacity=\".5\"/>",
  "document-text": "<path d=\"M3 10C3 6.22876 3 4.34315 4.17157 3.17157C5.34315 2 7.22876 2 11 2H13C16.7712 2 18.6569 2 19.8284 3.17157C21 4.34315 21 6.22876 21 10V14C21 17.7712 21 19.6569 19.8284 20.8284C18.6569 22 16.7712 22 13 22H11C7.22876 22 5.34315 22 4.17157 20.8284C3 19.6569 3 17.7712 3 14V10Z\" opacity=\".5\"/><path d=\"M8 12H16\"/><path d=\"M8 8H16\"/><path d=\"M8 16H13\"/>",
  "clock-circle": "<circle cx=\"12\" cy=\"12\" r=\"10\" opacity=\".5\"/><path stroke-linejoin=\"round\" d=\"M12 8V12L14.5 14.5\"/>",
  "check-circle": "<circle cx=\"12\" cy=\"12\" r=\"10\" opacity=\".5\"/><path stroke-linejoin=\"round\" d=\"M8.5 12.5L10.5 14.5L15.5 9.5\"/>",
  "magic-stick": "<path d=\"M8.03339 3.65784C8.37932 2.78072 9.62068 2.78072 9.96661 3.65785L11.0386 6.37599C11.1442 6.64378 11.3562 6.85576 11.624 6.96137L14.3422 8.03339C15.2193 8.37932 15.2193 9.62068 14.3422 9.96661L11.624 11.0386C11.3562 11.1442 11.1442 11.3562 11.0386 11.624L9.96661 14.3422C9.62067 15.2193 8.37932 15.2193 8.03339 14.3422L6.96137 11.624C6.85575 11.3562 6.64378 11.1442 6.37599 11.0386L3.65784 9.96661C2.78072 9.62067 2.78072 8.37932 3.65785 8.03339L6.37599 6.96137C6.64378 6.85575 6.85576 6.64378 6.96137 6.37599L8.03339 3.65784Z\"/><path d=\"M16.4885 13.3481C16.6715 12.884 17.3285 12.884 17.5115 13.3481L18.3121 15.3781C18.368 15.5198 18.4802 15.632 18.6219 15.6879L20.6519 16.4885C21.116 16.6715 21.116 17.3285 20.6519 17.5115L18.6219 18.3121C18.4802 18.368 18.368 18.4802 18.3121 18.6219L17.5115 20.6519C17.3285 21.116 16.6715 21.116 16.4885 20.6519L15.6879 18.6219C15.632 18.4802 15.5198 18.368 15.3781 18.3121L13.3481 17.5115C12.884 17.3285 12.884 16.6715 13.3481 16.4885L15.3781 15.6879C15.5198 15.632 15.632 15.5198 15.6879 15.3781L16.4885 13.3481Z\" opacity=\".5\"/>",
  "copy": "<path d=\"M6 11C6 8.17157 6 6.75736 6.87868 5.87868C7.75736 5 9.17157 5 12 5H15C17.8284 5 19.2426 5 20.1213 5.87868C21 6.75736 21 8.17157 21 11V16C21 18.8284 21 20.2426 20.1213 21.1213C19.2426 22 17.8284 22 15 22H12C9.17157 22 7.75736 22 6.87868 21.1213C6 20.2426 6 18.8284 6 16V11Z\"/><path d=\"M6 19C4.34315 19 3 17.6569 3 16V10C3 6.22876 3 4.34315 4.17157 3.17157C5.34315 2 7.22876 2 11 2H15C16.6569 2 18 3.34315 18 5\" opacity=\".5\"/>",
  "download": "<path d=\"M3 15C3 17.8284 3 19.2426 3.87868 20.1213C4.75736 21 6.17157 21 9 21H15C17.8284 21 19.2426 21 20.1213 20.1213C21 19.2426 21 17.8284 21 15\" opacity=\".5\"/><path d=\"M12 3V16M8 11.625L12 16L16 11.625\"/>",
  "refresh": "<path d=\"M3.67981 13L3.67981 11.3333C3.67981 6.73096 7.4402 3 12.0789 3C15.1178 3 17.7799 4.60136 19.2545 7M2 11.3333L3.67981 13L5.35962 11.3333\"/><path d=\"M20.3137 11V12.6667C20.3137 17.269 16.5389 21 11.8825 21C8.83189 21 6.1597 19.3986 4.67944 17M21.9999 12.6667L20.3137 11L18.6274 12.6667\" opacity=\".5\"/>",
  "alt-arrow-left": "<path d=\"M15 5L9 12L15 19\" opacity=\".5\"/><path d=\"M12 8.5L9 12L15 19\"/>",
  "danger-triangle": "<path d=\"M5.31171 10.7615C8.23007 5.58716 9.68925 3 12 3C14.3107 3 15.7699 5.58716 18.6883 10.7615L19.0519 11.4063C21.4771 15.7061 22.6897 17.856 21.5937 19.428C20.4978 21 17.7864 21 12.3637 21H11.6363C6.21356 21 3.50217 21 2.40626 19.428C1.31034 17.856 2.52291 15.7061 4.94805 11.4063L5.31171 10.7615Z\" opacity=\".5\"/><path d=\"M12 8V13\"/><path stroke-linejoin=\"round\" d=\"M12 16H12.0001\"/>"
};

export function renderIcon(name, options = {}) {
  const rawBody = ICON_BODIES[name] || ICON_BODIES['document-text'];
  const count = ++iconCounter;
  const gradId = 'dg-iris-' + name + '-' + count;
  const extraClass = options.class ? (' ' + options.class) : (options.live ? ' dg-icon--live' : '');
  const a11y = options.label ? ('role="img" aria-label="' + options.label.replace(/"/g, '&quot;') + '"') : 'aria-hidden="true"';

  const processed = rawBody.replace(/<(path|circle|ellipse|line|rect)\b([^>]*?)(?:\/?>|\s*\/>)/g, (match, tag, attrs) => {
    const isSoft = /opacity=["']\.5["']/.test(attrs);
    const cleanAttrs = attrs.replace(/\s*opacity=["']\.5["']/, '').trim();
    if (isSoft) {
      return `<${tag} class="dg-stroke dg-stroke--2 dg-stroke--soft" pathLength="1"${cleanAttrs ? ' ' + cleanAttrs : ''}/>`;
    } else {
      return `<${tag} class="dg-stroke dg-stroke--iris" stroke="url(#${gradId})" pathLength="1"${cleanAttrs ? ' ' + cleanAttrs : ''}/>`;
    }
  });

  return `<svg class="dg-icon dg-icon--iris${extraClass}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" ${a11y}>` +
    `<defs><linearGradient id="${gradId}" gradientUnits="userSpaceOnUse" x1="3" y1="3" x2="21" y2="21">` +
    `<stop offset="0%" stop-color="var(--iris-rose)"/>` +
    `<stop offset="25%" stop-color="var(--iris-peach)"/>` +
    `<stop offset="50%" stop-color="var(--iris-lime)"/>` +
    `<stop offset="75%" stop-color="var(--iris-sky)"/>` +
    `<stop offset="100%" stop-color="var(--iris-lilac)"/>` +
    `</linearGradient></defs>` +
    `<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.5">${processed}</g></svg>`;
}
