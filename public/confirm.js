// "Are you sure" (src/ui/confirm.ts) on every page: Keep it closes the question; Yes posts once, however many taps.
// A form marked data-once (Send, a reply, Add a person) posts once the same way. Heard on the document, so a question
// put on the page later (a photo swiped to, photo-swipe.js) works the same. A post that never gets there (a weak signal,
// then the browser's Stop) leaves the page as it was, so the form works again after a while; the site takes the same words
// sent twice as one.
const AGAIN_MS = 20_000;
let posts = 0;
function again(form) {
	delete form.dataset.sent;
	for (const button of form.querySelectorAll("button")) button.disabled = false;
}
const ONCE = ".confirm form, form[data-once]";
document.addEventListener("click", (e) => {
	const keep = e.target?.closest?.(".confirm [data-keep]");
	if (keep) keep.closest("details").open = false;
});
document.addEventListener("submit", (e) => {
	const form = e.target?.closest?.(ONCE);
	if (!form) return;
	if (form.dataset.sent) { e.preventDefault(); return; }
	const post = String(++posts);
	form.dataset.sent = post;
	// Greyed out once this tap's post has started, so the page shows it's on its way.
	setTimeout(() => { for (const button of form.querySelectorAll("button:not([data-keep])")) button.disabled = true; });
	setTimeout(() => { if (form.dataset.sent === post) again(form); }, AGAIN_MS);
});
// Back to this page from the browser's cache (as signin.js): the questions and forms work again.
window.addEventListener("pageshow", (e) => {
	if (!e.persisted) return;
	for (const form of document.querySelectorAll(ONCE)) again(form);
});
