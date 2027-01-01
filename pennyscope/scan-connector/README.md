# PennyScope scanner

Part of PennyScope. Load this folder in Chrome as described in `../README.md`.

**Send results to website** posts saved rows to the private PennyScope website through your open, signed-in tab. It sends deals first, then one row for each other product so the website can learn its name. Sending twice is safe.

It runs in your own signed-in Home Depot tab. Prices come first, then aisles for deals, then photos and a few SKU searches. If Home Depot answers 403 or 429 it stops, keeps what it has and waits for you to press Resume.
