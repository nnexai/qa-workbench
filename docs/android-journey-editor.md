# Create an Android journey in the web app

Use the editor to cover a new path in an app that is already registered. You need no JSON, code or Android SDK. [Import or replace an APK](android-driver.md) with the CLI. If the owner allows it, you can also [add an app in the web app](android-driver.md#add-an-app-in-the-web-app).

1. Open **Apps → New Android journey** and choose an app build. You can also choose **New journey for this app** on an existing journey.
2. Enter the outcome as the title. Check the short name used by links and the CLI.
3. Add steps, or copy the steps from the chosen journey. Use the arrows to change their order. **Undo** restores removed, cleared or replaced steps until the next edit.
4. Fill in the final check. Every journey ends with it, so it cannot be moved or removed.
5. Choose **Review journey** and read the exact actions. Then choose **Save journey**.
6. Preview and run the new journey on the page that opens.

## Find the right control

- Copy one whole line as shown in the app, including capital letters. “Save” does not match “Save note”.
- Use the accessibility description for a button with only an icon. TalkBack reads it aloud.
- A tap needs exactly one match. If a label appears twice, ask the app team for the resource ID. Enter `note_title`, without the package or `:id/`.
- For something further down a list, add **Scroll until visible** first. Then tap or check it.
- Tap an empty text field before typing. Password fields are not supported.
- Add a check after each important tap. End with something that appears only when the outcome worked.

## Scroll to an item

**Scroll until visible** moves one page at a time in the chosen direction and stops when exactly one match is visible. It never taps. **Scroll limit** is the most pages to try, up to 20, and is 10 if blank.

If a screen has more than one scrolling area, open **Step options** and enter the **Scrolling area ID**. The step then looks only inside that area. Close the keyboard with **Press Back** before you scroll, because a match behind it is not accepted. The [scroll rules](android-driver.md#reach-something-further-down) list what passes, fails and stays inconclusive.

## Fresh phone

The phone starts fresh, without internet access. Create any data the path needs. After **Restart the phone and reopen the app**, add a check for saved data.

## Test data and privacy

Enter invented text such as `Test note 17`. Use 1–64 letters, digits, spaces or `. @ _ -`, starting with a letter or digit. New text is stored with the journey and can appear in screenshots and reports. Never enter real personal data, passwords or codes.

Copying steps keeps the actions, order, resource IDs, wait times, scroll options and safe labels. It never sends earlier typed text to the browser. Labels and step names that share text or a word with any earlier input are withheld as well. This can blank a harmless label. The editor explains each blank label or text field and requires a new value. It never fills in a substitute.

Unfinished work stays in the current browser tab. Reloading or closing the tab discards it.

## What is checked

- The review is tied to the registered package, APK SHA-256 and complete source journey. A changed build or journey needs another review. Your steps stay in the editor.
- Saving reads the whole private APK again. Missing, linked or altered files are refused, even at the same size.
- The new journey gets its own private APK copy. Temporary files are removed after success, failure or cancellation. The original journey never changes.
- Existing names are refused, including unreadable registrations. The web app cannot edit or remove a journey.
- A journey has 1–24 steps and must end with a visible check. The review also points out checks that could pass without proving the outcome.

Use `qa android add NAME --apk new.apk --replace` for one journey. To [update every journey on the same APK](android-updates.md), preview `qa android update NAME --apk new.apk --plan` or [use the web app](android-updates.md#in-the-web-app). Only offline Android journeys can be used in the editor.
