import { useState } from "react";

export function siteUrl(): string {
  return `${location.origin}${location.pathname}`;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied ✓" : label}
    </button>
  );
}

function CopyLine({ value }: { value: string }) {
  return (
    <div className="copybox">
      <code>{value}</code>
      <CopyButton text={value} />
    </div>
  );
}

export function IphoneSetup() {
  const [mode, setMode] = useState<"quiet" | "instant">("quiet");
  const site = siteUrl();
  const sample = "Rs 1.00 debited from A/c XX0000 to TEST MERCHANT. This is a test from the setup page.";

  return (
    <div className="setup">
      <p className="small muted" style={{ marginTop: 0 }}>
        iOS doesn't let websites read your Messages. A <strong>Shortcuts automation</strong> passes each bank SMS to this page
        instead. It's free, built into iOS, and the messages never touch a server: they go straight from your Messages to this
        page on your phone.
      </p>

      <div className="seg" role="group" aria-label="Setup style">
        <button aria-pressed={mode === "quiet"} onClick={() => setMode("quiet")}>Collect, review later</button>
        <button aria-pressed={mode === "instant"} onClick={() => setMode("instant")}>Pop up right away</button>
      </div>

      {mode === "quiet" ? (
        <>
          <p className="small muted">
            Bank SMS are saved quietly to a file. Tap a <strong>Review Expenses</strong> icon on your Home Screen whenever you like,
            and everything since last time pops up here, one by one. <span className="tag">Recommended</span>
          </p>
          <h3>Part 1 · Automation that saves every message</h3>
          <p className="small muted">
            Catch <strong>every</strong> message and let the app decide. It reads each one and keeps only spends and card bill payments. Chats,
            OTPs, offers and bank notices are skipped, and their text isn't saved. This way no spend is missed because its SMS used an unexpected
            word.
          </p>
          <ol className="steps">
            <li>Open <strong>Shortcuts</strong> → <strong>Automation</strong> → <kbd>+</kbd> → <strong>Message</strong>.</li>
            <li>
              Leave <strong>Sender</strong> and <strong>Message Contains</strong> empty, so it runs for every message. Choose{" "}
              <strong>Run Immediately</strong> → <strong>Next</strong> → <strong>New Blank Automation</strong>.
              <span className="small muted">
                {" "}If iOS won't let you continue without a filter, set <strong>Message Contains</strong> to <code>Rs</code>, then make two more
                automations with the same actions for <code>INR</code> and <code>₹</code>. Between them they catch nearly every bank message.
              </span>
            </li>
            <li>
              Add action <strong>Text</strong>. Type <code>###</code> and a space. Then from the variable bar insert <strong>Current Date</strong>,
              tap it, and set <em>Date Format</em> to <strong>ISO 8601</strong> (turn on <em>Include Time</em>). Press return to start a new line, insert{" "}
              <strong>Shortcut Input</strong>, tap it and choose <strong>Content</strong>.
            </li>
            <li>
              Add action <strong>Append to Text File</strong>. Append the <em>Text</em> to file <code>expenses-inbox.txt</code> in the{" "}
              <strong>Shortcuts</strong> folder, with <strong>Make New Line</strong> on.
            </li>
            <li>
              Tap <strong>Done</strong>. Once it works, delete your older automations for single words (<code>debited</code>, <code>Spent</code>,{" "}
              <code>Sent</code>, <code>HDFC</code>, <code>CARDMEMBER</code>…). Keeping them does no harm: a message caught twice is only counted once.
            </li>
            <li>
              Run <strong>Review Expenses</strong> (Part 2) at least once a day, so the file stays small. It's emptied every time, and it only lives in
              your own iCloud Drive.
            </li>
            <li>
              <em>Only while tracking down a missing expense:</em> add a second <strong>Append to Text File</strong> with the same <em>Text</em> to{" "}
              <code>expenses-log.txt</code>. That file is never emptied, so it shows whether the iPhone caught a message at all. It also collects
              your chats, so remove that action and delete the file when you're done.
            </li>
          </ol>
          <h3>Part 2 · The “Review Expenses” shortcut</h3>
          <ol className="steps">
            <li>In the <strong>Shortcuts</strong> tab tap <kbd>+</kbd> and name it <strong>Review Expenses</strong>.</li>
            <li>
              <strong>Get File from Folder</strong>: folder <strong>Shortcuts</strong>, path <code>expenses-inbox.txt</code>. Turn off{" "}
              <em>Error If Not Found</em>.
            </li>
            <li>
              <strong>Base64 Encode</strong> the <em>File</em>. Tap the <kbd>›</kbd> on the action and set <strong>Line Breaks</strong> to{" "}
              <strong>None</strong>.
              <span className="small muted"> (Not "URL Encode": iOS mistakes UPI IDs and emails in your messages for links, and fails with "missing a hostname".)</span>
            </li>
            <li>
              <strong>Text</strong>: paste this, then insert <strong>Base64 Encoded</strong> right after it, with no space or new line:
              <CopyLine value={`${site}#inbox64=`} />
            </li>
            <li><strong>Open URLs</strong> with that <em>Text</em>.</li>
            <li>
              Empty the file so the same messages aren't sent next time. Add <strong>Text</strong> and type a single space, then add{" "}
              <strong>Save File</strong>: turn off <em>Ask Where to Save</em>, set the path to <code>expenses-inbox.txt</code> and turn on{" "}
              <em>Overwrite If File Exists</em>. This doesn't ask you anything.
              <span className="small muted">
                {" "}(Using <strong>Delete</strong> instead works too, but iOS asks for confirmation each time. For it, tap the blue <em>Text</em> →
                Clear Variable → Select Variable → the <strong>File</strong> from the first action.)
              </span>
            </li>
            <li>Tap the shortcut's name → <strong>Add to Home Screen</strong>. Use this icon to open the app from now on: it brings in new messages first.</li>
          </ol>
        </>
      ) : (
        <>
          <p className="small muted">
            The moment a bank SMS arrives, Safari opens this page with that transaction ready to sort. Quicker to set up, but it pops up every time.
            This style needs a keyword: don't use it for every message, or Safari opens for every chat.
          </p>
          <ol className="steps">
            <li>Open <strong>Shortcuts</strong> → <strong>Automation</strong> → <kbd>+</kbd> → <strong>Message</strong>.</li>
            <li>
              <strong>Message Contains</strong>: <code>debited</code>. Choose <strong>Run Immediately</strong> → <strong>Next</strong> →{" "}
              <strong>New Blank Automation</strong>.
            </li>
            <li>
              Add <strong>Base64 Encode</strong>. Tap its input → <strong>Shortcut Input</strong> → tap it again → <strong>Content</strong>. Tap the{" "}
              <kbd>›</kbd> and set <strong>Line Breaks</strong> to <strong>None</strong>.
            </li>
            <li>
              Add <strong>Text</strong>: paste this, then insert <strong>Base64 Encoded</strong> right after it, with no space:
              <CopyLine value={`${site}#add64=`} />
            </li>
            <li>Add <strong>Open URLs</strong> with that <em>Text</em>. Tap <strong>Done</strong>.</li>
            <li>Repeat for <code>Spent</code> and <code>Sent</code>: one plain word each.</li>
          </ol>
        </>
      )}

      <div className="callout">
        <strong>Important</strong>
        <ul>
          <li>
            Use this page in <strong>Safari</strong>: your data lives in Safari on this phone, and the shortcut opens Safari. You can also add
            this page to your Home Screen (Share → <strong>Add to Home Screen</strong>). It opens in Safari with the same data.
          </li>
          <li>Safari may clear website data you haven't opened for a while. <strong>Save a backup</strong> now and then (below).</li>
        </ul>
      </div>

      <div className="row wrap" style={{ marginTop: 12 }}>
        <a className="btn" href={`${site}#add=${encodeURIComponent(sample)}`}>
          🧪 Test the hand-off
        </a>
        <span className="small muted">Adds a ₹1 test transaction the same way your iPhone will.</span>
      </div>

      <h3>Payments that don't send an SMS (GPay, PhonePe, SBI)</h3>
      <p className="small muted">
        iOS doesn't let any website or Shortcut read GPay or PhonePe. The next best thing: when you leave the payment app, this page opens a
        quick form, and you type the amount and who you paid (about 5 seconds). If your bank texts you about it later anyway, the app notices
        the match and asks before counting it twice.
      </p>
      <ol className="steps">
        <li>Shortcuts → <strong>Automation</strong> → <kbd>+</kbd> → <strong>App</strong>.</li>
        <li>Choose <strong>Google Pay</strong> and <strong>PhonePe</strong> (and Paytm or BHIM if you use them). Select <strong>Is Closed</strong> only, and <strong>Run Immediately</strong> → <strong>Next</strong>.</li>
        <li>
          <strong>New Blank Automation</strong> → add <strong>Open URLs</strong> with this link:
          <CopyLine value={`${site}#quick`} />
        </li>
        <li>Tap <strong>Done</strong>. When you close the app without paying, just close the form.</li>
      </ol>
      <h3>Bank alert emails (HDFC UPI from 1 Jan 2027)</h3>
      <p className="small muted">
        From 1 Jan 2027 HDFC stops SMS for UPI payments up to ₹500 but keeps emailing them. The app reads those emails too, so collect them the
        same way:
      </p>
      <ol className="steps">
        <li>
          Shortcuts → <strong>Automation</strong> → <kbd>+</kbd> → <strong>Email</strong>. Set <strong>Sender</strong> to the address HDFC's
          alert emails come from (open one in the Mail app to see it). Choose <strong>Run Immediately</strong> → <strong>Next</strong> →{" "}
          <strong>New Blank Automation</strong>.
        </li>
        <li>
          Add the same two actions as Part 1: <strong>Text</strong> (<code>###</code>, Current Date in ISO 8601, new line, then{" "}
          <strong>Shortcut Input</strong> → its <strong>Body</strong> or <strong>Content</strong>) and <strong>Append to Text File</strong>{" "}
          <code>expenses-inbox.txt</code>.
        </li>
        <li>
          The emails must arrive in Apple's <strong>Mail</strong> app. If you use the Gmail app, add the account under Settings → Apps → Mail →
          Mail Accounts.
        </li>
      </ol>
      <details className="small">
        <summary>Why doesn't SBI text me every time?</summary>
        <ul className="muted">
          <li>
            A common reason is <strong>UPI Lite</strong>: small payments come from a Lite balance on your phone, and banks don't send an SMS for
            each one. Turning UPI Lite off in GPay/PhonePe makes every payment go through your account, which usually brings the SMS back.
          </li>
          <li>Some banks also skip SMS for small UPI amounts. Check your SBI app or net banking for SMS/email alert settings.</li>
          <li>
            If SBI emails you alerts, add a Shortcuts automation with the <strong>Email</strong> trigger (sender contains <code>sbi</code>) and the same
            actions as the SMS one above, using the email's body instead of the message content.
          </li>
          <li>Either way, the GPay/PhonePe automation above catches what the bank doesn't tell you, and you can always tap <strong>＋ Add</strong>.</li>
        </ul>
      </details>

      <details className="small" style={{ marginTop: 14 }}>
        <summary>Sharing with friends</summary>
        <p className="muted">
          Send them this page's link. Everyone's data stays on their own phone, so there are no accounts and no one sees anyone else's
          spending. To save them time, build the <em>Review Expenses</em> shortcut once, then in Shortcuts long-press it →{" "}
          <strong>Share</strong> → <strong>Copy iCloud Link</strong> and send that too. They tap it, then tap <strong>Add Shortcut</strong>.
          Automations can't be shared, so each friend makes their own (Part 1).
        </p>
      </details>
      <details className="small" style={{ marginTop: 10 }}>
        <summary>Not working?</summary>
        <ul className="muted">
          <li>The automation must be set to <strong>Run Immediately</strong>.</li>
          <li>
            <strong>The inbox file has messages but nothing pops up?</strong> Open the app with the <strong>Review Expenses</strong> icon, not a
            bookmark: only the shortcut brings the file's messages in. Then check <strong>Settings → Diagnostics</strong>. “The inbox file isn't
            being emptied” means the shortcut's last step failed: use <strong>Save File</strong> with <em>Overwrite If File Exists</em> on, and the
            same file name as the automation. “Skipped … personal messages” means the app read them and found no spend.
          </li>
          <li>
            Check <strong>Settings → Diagnostics</strong> in this app: it lists every bank message the app received and why any was skipped (chats, OTPs and ads only as a count). If a message
            isn't there, look in <code>expenses-log.txt</code> to see whether the iPhone caught it.
          </li>
          <li>iOS only runs an automation for messages that arrive after you create or change it. Older ones can be pasted with Paste from clipboard.</li>
          <li>
            A kind of message never arrives (e.g. credit-card spends)? Change that automation's trigger to one plain word such as{" "}
            <code>Spent</code>, and check its two actions match the working one exactly, saving to the same file name.
          </li>
          <li>The first run may ask to allow access to the file or to open Safari. Choose <strong>Always Allow</strong>.</li>
          <li>Check the <em>Text</em> action uses <em>Shortcut Input → Content</em>, not the whole message.</li>
          <li>
            <em>"The URL mailto:… is missing a hostname"</em>: replace <strong>URL Encode</strong> with <strong>Base64 Encode</strong> (Line Breaks:
            None) and use the <code>#inbox64=</code> / <code>#add64=</code> link above.
          </li>
          <li>If the shortcut stops with an error, nothing is deleted, so your collected messages are safe. Fix it and run it again.</li>
          <li>You can always copy a bank SMS and use <strong>Paste from clipboard</strong> below.</li>
        </ul>
      </details>
    </div>
  );
}
