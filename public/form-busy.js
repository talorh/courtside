// Someone part way through a form on this page: a field has the focus, or one has been typed in, ticked or chosen, or a
// delete's "are you sure" is open. A page that reloads by itself (page-refresh.js, whep-wait.js) waits for them, so a
// coach's note or a clip isn't wiped out.

/** The choice the page marked (the first when it marks none): what a dropdown shows before anyone touches it. */
const markedChoice = (select) => Math.max(0, [...select.options].findIndex((o) => o.defaultSelected));

function changed(field) {
	// A dropdown with nothing in it can't have been changed.
	if (field.tagName === "SELECT") return field.options.length > 0 && field.selectedIndex !== markedChoice(field);
	if (field.type === "checkbox" || field.type === "radio") return field.checked !== field.defaultChecked;
	return field.value !== field.defaultValue;
}

export const midForm = (doc = document) => Boolean(doc.querySelector("details.confirm[open]"))
	|| [...doc.querySelectorAll("input, textarea, select")].some((field) => field === doc.activeElement || changed(field));
