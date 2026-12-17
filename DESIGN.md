# CampusLoop visual design system

CampusLoop is a student-to-student marketplace for textbooks and school supplies. Textbooks are the primary product category; stationery, calculators, notebooks, binders, and other student essentials are supported as well.

## Visual direction
Warm editorial bookstore meets modern campus marketplace. The interface should feel welcoming, confident, useful, and professionally designed—not like a default Bootstrap template and not like a children's stationery store.

## Palette
- Plum: `#34213D` — navigation, major headings, important structure.
- Muted purple: `#765477` — secondary emphasis, selected states, supporting accents.
- Terracotta: `#C95632` — primary actions and important links.
- Warm paper: `#F7F0E9` — page background.
- Sheet: `#FFFAF5` — cards, forms, and content surfaces.
- Marigold: `#F2C14E` — prices and small highlights.
- Sage: `#879B82` — supporting illustration and category accents.
- Blush: `#F4DFDC` — soft backgrounds.
- Ink: `#2D1D2B` — body text.
- Muted: `#655563` — supporting text.
- Rule: `#DDCFC9` — borders and dividers.

## Typography
Use Literata for display headings and Atkinson Hyperlegible Next for body copy and controls. Use sentence case. Avoid all-caps body labels; small eyebrow labels may use uppercase sparingly.

## Product imagery
Use seller-uploaded listing images as the product source of truth. Do not substitute book-cover art for school supplies. Decorative homepage artwork may use CSS illustrations. If a listing has no image, use a neutral branded placeholder rather than a random stock photo.

## Product hierarchy
Textbooks should remain visually prominent in the homepage and browse experience, but category controls and cards must support `Textbook`, `School Supplies`, and `Other`. Product cards should adapt to the real listing image and title rather than assuming every listing is a book.

## Interface rules
- Keep buyer and seller navigation visually related and role-appropriate.
- Use terracotta for primary actions, plum for navigation and strong structure, and marigold for prices.
- Keep cards warm and lightly bordered; use shadows sparingly.
- Keep forms readable, clearly grouped, and responsive.
- Messages should retain their two-pane workflow and security-related UI; visual changes must not alter messaging logic.
- Maintain accessible contrast, visible focus states, and mobile usability.

## Scope and implementation safeguards
This refresh is presentation-only. Do not change Firebase configuration, authentication, database rules, controllers, models, JavaScript behaviour, form IDs, template data fields, or route/action names as part of visual styling.
