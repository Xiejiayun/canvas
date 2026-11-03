/** Shared real-browser fixtures for hosted and Electron inspection adapters. */
export const inputContrastFixture = `<!doctype html><html lang="en"><head><title>Input contrast</title><style>
body{background:white;color:#111;font:16px Arial}input,textarea{display:block;background:white;color:#111;font:16px Arial;opacity:1}input::placeholder,textarea::placeholder{color:#6f7d78;opacity:1}
#low-value,#low-area{color:#999}#painted{-webkit-text-fill-color:#999}#large{font-size:24px;color:#777}
#hidden-placeholder::placeholder{opacity:0}#uncertain{background:rgba(0,0,0,.4);color:#999}#transparent{background:transparent;color:#999}
</style></head><body>
<input id="low-placeholder" aria-label="Name" placeholder="Name hint">
<input id="low-value" aria-label="Existing name" value="private-sample">
<textarea id="low-area" aria-label="Notes">private-notes</textarea>
<input id="painted" aria-label="Painted text" value="private-painted">
<input id="transparent" aria-label="Transparent field" value="private-transparent">
<input id="has-value" aria-label="Filled field" placeholder="Not painted" value="Readable">
<input id="empty" aria-label="Empty field" style="color:#999">
<input id="disabled" aria-label="Disabled" disabled placeholder="Unavailable">
<fieldset disabled><input id="fieldset-disabled" aria-label="Disabled fieldset" placeholder="Unavailable"></fieldset>
<input id="aria-disabled" aria-label="Unavailable" aria-disabled="true" placeholder="Unavailable">
<input id="hidden" aria-label="Hidden" hidden placeholder="Hidden">
<input id="hidden-placeholder" aria-label="No painted hint" placeholder="Hidden">
<input id="uncertain" aria-label="Alpha background" value="Uncertain">
<div style="opacity:.5"><input id="ancestor-opacity" aria-label="Composited" placeholder="Uncertain"></div>
<div style="filter:invert(1)"><input id="ancestor-filter" aria-label="Filtered" placeholder="Uncertain"></div>
<input id="image" aria-label="Image background" placeholder="Uncertain" style="background-image:linear-gradient(white,black)">
<input id="large" aria-label="Large text" value="Readable large text">
<textarea id="live" aria-label="New notes" style="color:#999"></textarea>
</body></html>`;

export const blurSubmissionFixture = `<!doctype html><html lang="en"><head><title>First pointer submission</title><style>
body{margin:0;padding:24px;background:white;color:#111;font:16px Arial}input,button{display:block;font:inherit;padding:12px}button{height:44px;width:200px}#error:not([hidden]){height:70px;margin:0}
</style></head><body><form novalidate><label for="email">Email</label><input id="email" type="email"><p id="error" hidden>Enter a valid email.</p><button id="submit">Continue</button></form><p id="result">Not submitted</p><script>
const email=document.getElementById('email'),button=document.getElementById('submit');let pointerStarted=false,order='';
button.addEventListener('mousedown',()=>{pointerStarted=true});
email.addEventListener('blur',()=>{if(!email.validity.valid){if(!order)order=pointerStarted?'down-before-blur':'blur-before-down';document.getElementById('error').hidden=false}});
document.querySelector('form').addEventListener('submit',event=>{event.preventDefault();email.setAttribute('aria-invalid','true');email.focus();document.getElementById('result').textContent=order});
</script></body></html>`;
