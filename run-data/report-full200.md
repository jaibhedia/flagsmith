**No significant difference: keep `win_crypto`.**

Play rate: A 39.1%, B 52.8%. Difference +13.6 points (+34.9% relative), two-proportion z-test p = 0.054.

| Version | n | Plays | Play rate | 95% CI | Prizes | Skipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A win_crypto | 92 | 36 | 39.1% | 29.8% to 49.3% | 2/92 (2.2%) | 0 |
| B no_wallet | 108 | 57 | 52.8% | 43.4% to 61.9% | 3/108 (2.8%) | 0 |

Run `full200`: 200 valid decisions from 200 personas, 0 skipped, model `gemini-3.5-flash-lite`. Traffic split 92 to 108 (sample ratio check p = 0.258). Guardrail `prizes_clicked`: A 2.2%, B 2.8% (p = 0.785).

This is the local analysis. The pre-registered rule goes by Flagsmith’s own result; this z-test decides only if Flagsmith is still processing.

#### By crypto experience

| Crypto experience | A plays | B plays | Gain for B |
| --- | ---: | ---: | ---: |
| never used crypto | 18/45 (40.0%) | 29/49 (59.2%) | +19.2 pts |
| heard of crypto | 9/21 (42.9%) | 12/19 (63.2%) | +20.3 pts |
| owns a crypto wallet | 6/17 (35.3%) | 10/28 (35.7%) | +0.4 pts |
| active crypto trader | 3/9 (33.3%) | 6/12 (50.0%) | +16.7 pts |

Biggest gain for B: heard of crypto (+20.3 points). Never used crypto +19.2 points vs everyone else +9.2 points (difference: p = 0.473).

#### Why they did it

**A win_crypto**

- 36 clicked Play: Love leaderboards and competitive tournaments (14); Competitive and want to play immediately (12); Bored waiting in a queue (8)
- 2 clicked Prizes: Check prizes before trusting (2)
- 54 left: Suspicious crypto scam ads (18); No time during break or commute (16); Privacy and data concerns (13)

> "I love leaderboards and competing against people worldwide, so I want to jump right into the arcade tournament." João, 25, Recife, heard of crypto (clicked Play)
>
> "I trade crypto actively, so I want to check the actual prize pool before trusting this." Ayesha, 27, Faisalabad, active crypto trader (clicked Prizes)
>
> "Looks like another sketchy get-rich-quick ad. I am not falling for this crypto nonsense." Rahul, 35, Hyderabad, never used crypto (left)

**B no_wallet**

- 57 clicked Play: Short break or waiting and wants instant play (19); No crypto wallet or downloads required (16); Loves leaderboards and competitive arcade battles (16)
- 3 clicked Prizes: Check leaderboard rewards and prizes (3)
- 48 left: Distrust of sketchy scam and crypto ads (28); Privacy concerns on browser games (11); Too busy working or commuting (5)

> "I am on a short work break, love competing, and it lets me jump straight into arcade battles without any crypto hassle." Ashley, 27, Chicago, never used crypto (clicked Play)
>
> "I am skeptical of ads, but I want to check the leaderboard prizes before playing." Ngozi, 38, Ibadan, owns a crypto wallet (clicked Prizes)
>
> "I am very skeptical of random win-money ads and don't trust browser games asking about wallets." Yasmin, 42, Alexandria, owns a crypto wallet (left)
