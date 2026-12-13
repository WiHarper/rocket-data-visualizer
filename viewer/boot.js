// Runs in the page head, before anything is drawn: is this the first visit (which shows the About
// text), and are the logo and fonts ready? Until they are, the loading screen stays plain, so its
// parts appear together.
"use strict";
(function () {
  const root = document.documentElement, logo = new Image();
  let first = true;
  try { first = !localStorage.getItem("fv.seen"); } catch (e) { /* storage blocked */ }
  root.classList.toggle("first", first);
  root.classList.add("boot");
  const show = () => root.classList.remove("boot");
  logo.src = "favicon.ico";
  Promise.allSettled([document.fonts.load("700 30px 'Geist Mono'"), document.fonts.load("400 16px Roboto"), logo.decode()]).then(show);
  setTimeout(show, 2000);
})();
