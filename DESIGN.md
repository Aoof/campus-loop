---
version: alpha
name: CampusLoop
description: A marketplace where students sell used course textbooks to students on the same campus; plain, legible and a little worn, like a well-used library copy.
colors:
  paper: "#f1f3f4"       # page ground: cool photocopy paper
  sheet: "#ffffff"       # surfaces that hold content (forms, bubbles, rows)
  ink: "#131d33"         # body text, blue-black ballpoint; 15.9:1 on paper
  muted: "#465066"       # secondary text; 7.0:1 on paper, 7.6:1 on sheet
  rule: "#cdd3d9"        # hairlines and borders
  pen: "#243b9e"         # actions and links; 9.1:1 on sheet
  pen-dark: "#192a76"    # pressed / hover state of pen
  highlighter: "#f7e84a" # one job: "new or unread", plus the price sticker
  alarm: "#b3261e"       # errors and destructive actions; 6.3:1 on sheet
typography:
  display:
    fontFamily: Literata
    fontSize: 2.75rem
    fontWeight: 650
    letterSpacing: -0.02em
  heading:
    fontFamily: Literata
    fontSize: 1.5rem
    fontWeight: 650
  body:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 1rem
    lineHeight: 1.55
rounded:
  sm: 4px
  md: 8px
spacing:
  sm: 0.5rem
  md: 1rem
  lg: 2rem
components:
  button-primary:
    backgroundColor: "{colors.pen}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.sm}"
    padding: 0.5rem 1rem
---

## Overview

CampusLoop is for students buying and selling used course textbooks on their own campus. Most visitors are in a hurry between classes, on a phone, and want a price, a condition and a way to message the seller. The look comes from the objects in that trade: photocopy paper, blue-black ballpoint ink, the highlighter a previous owner used, and the price sticker on the cover of a used book. It should feel like a tidy shelf, not a startup page.

## Colors

- **Paper (#f1f3f4):** cool, slightly grey ground, like a photocopy. Chosen to stay off the cream-and-terracotta cluster.
- **Sheet (#ffffff):** where content sits (forms, message bubbles from the other person, table rows).
- **Ink (#131d33):** all body text and headings; never pure black.
- **Muted (#465066):** secondary text only. Never lighter than this.
- **Rule (#cdd3d9):** borders and hairlines; surfaces are separated by rules, not shadows.
- **Pen (#243b9e):** the only action color: buttons, links, focus ring, own message bubbles.
- **Highlighter (#f7e84a):** has exactly one meaning, "look here, this is new": unread conversations, the nav count, the price sticker. It always carries ink text. Never use it for decoration or hover.
- **Alarm (#b3261e):** errors, delete, blocked.

## Typography

- **Literata** (variable, self-hosted) for headings, prices and the wordmark. It was designed for reading books on screens, which is what this product is about.
- **Atkinson Hyperlegible Next** (400/500/700, self-hosted) for everything else; made for legibility, so prices and conditions stay readable on a cracked phone at arm's length.
- Scale: 0.875 / 1 / 1.125 / 1.5 / 2 / 2.75rem. Headings are sentence case, one weight (650). No all-caps labels, no letter-spaced eyebrows. Large type is used once per page, in the page's h1.
- Emphasis inside a headline is never painted on one word; the whole line carries it.

## Layout

- Container 72rem; reading and form pages 40rem. Pages are left-aligned; nothing is centered except short auth forms.
- The home page is a two-column asymmetric split: statement on the left, a row of book spines on the right. Inner pages are a heading, then the work.
- The Messages page is a full-height two-pane tool, ruled not carded.

## Elevation & Depth

Flat. Surfaces are `sheet` with a 1px `rule` border. No box-shadows except the price sticker (one small shadow, because it is a physical object stuck on top). Menus and modals may use Bootstrap's default shadow.

## Shapes

4px on buttons, inputs and rows; 8px on modals and the price sticker's cousin, the book card; message bubbles keep soft 18px corners because they are speech, not chrome. Never `rounded-4` or pill buttons.

## Components

- **Nav:** paper ground, 1px bottom rule, wordmark in Literata 700, text links in ink. The Messages count is a highlighter chip.
- **Footer:** one line: copyright left, Privacy right. Same on every page.
- **Page header:** a breadcrumb link ("Dashboard") above an h1; no icons, no tile logo.
- **Price sticker:** highlighter ground, ink Literata 700 price, 4px radius, rotated -3deg, with a small shadow. Only on listing cards and the Messages listing strip.
- **Buttons:** primary = pen on sheet text; outline = pen border; destructive = alarm. 4px radius.

## Do's and Don'ts

- Do reuse the nav, footer, tokens and page header above on every page.
- Do add a token here before a page uses it.
- Do keep highlighter to its one meaning.
- Don't use: SD1 cream and terracotta, SD2 near-black with one neon, SD4 mono or all-caps chrome and middle-dot metadata, SD5 one accented headline word, SD6 decorative 01/02/03, K6 icon-in-tinted-square logo tiles, K2 `rounded-4 shadow-sm` on every surface, emoji bullets, arrow glyphs on links.
- Don't change: the Bootstrap grid and form behaviour (this theme sits on top of it).
