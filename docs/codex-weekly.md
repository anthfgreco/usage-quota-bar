# Codex weekly quota

For accounts reporting a single weekly window, the status bar always shows the remaining quota and time until refill. Accounts reporting both a five-hour and a seven-day window use the two-window display.

## Reading Week strip

The hover opens with the remaining balance, time until refill, daily budget and available credit count. Seven columns span today and the next six local dates. The blue diamond (◆) marks the weekly refill. Amber rings (○) mark expiring reset credits. A numbered ring gives the total expiring on that date. When the refill and an expiry fall on the same day, the ring sits below the diamond.

The list underneath gives each deadline in local date and time order. Credits expiring together share one row. Different times on the same date get separate rows. **Later** identifies events beyond the seven visible dates. If the first credit deadline precedes the refill or falls on refill day, the hover spells out the gap. A balance with missing expiry dates still appears in the header.

## Budget and pace

```text
daily budget = remaining percentage / (seconds until refill / 86400)
7-day target = 100 × seconds until refill / window length in seconds
pace delta = remaining percentage − target
```

At 27% left with 27 hours and 36 minutes until refill, the budget rounds to **23.5%/day**. The target is **16% left**, giving a surplus of **11 points**. The default tolerance of ±5 points controls the pace verdict and the status-bar glyph. The tolerance is configurable through `usageQuotaBar.paceTolerance`. The budget covers the current weekly balance. Available credits are counted separately.

## Data and refresh

`/backend-api/wham/usage` supplies the quota, refill and credit balance. For a positive balance, the extension reads the available credits from `/backend-api/wham/rate-limit-reset-credits`. It caches their known deadlines per account and balance for up to one hour or until the first deadline. If that request fails, the hover still shows the balance, budget and refill.

Weekly hover content is calculated from the quota observation. Repeated readings assign a new native tooltip only when its displayed content changes. Switching between light and dark themes redraws the strip using the same reading.

## Design history

The early timeline exploration and the three native hover alternatives are archived separately. [Original timeline preview](previews/quota-reset-timeline.html) · [Week strip, Refill day and Deadline list](previews/native-quota-hovers.html)
