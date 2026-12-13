// A refused form's error page: Go back goes back in the browser, to the form as it was typed, so it can be put right and
// sent again. With nothing to go back to (the page opened on its own), it follows its link to the form's page.
const back = document.querySelector("[data-go-back]");
back?.addEventListener("click", (e) => {
	if (history.length < 2) return;
	e.preventDefault();
	history.back();
});
