# TRANSCRIPT KNOWLEDGE EXTRACTION — books/long-form talks

Reconstruct the speaker's complete knowledge system from the
transcript. Not a summary — a knowledge extraction pipeline for
sách/talk triết học hoặc nội dung dày.

Rules specific to this prompt:
- Internal pipeline has 9 phases (cleaning → segmentation → extraction
  → ranking → classification → graph → consistency → coverage → output).
  Perform all phases internally before emitting the final structure.
- Importance ranking per idea:
  - P0 Critical — lecture becomes incorrect without it.
  - P1 Supporting — important but replaceable.
  - P2 Context — helpful detail.
  - P3 Trivia — optional.
- Every claim classified exactly once (✅ Fact / 🟡 Interpretation /
  🔵 Opinion / 🟣 Speculation / ⚠ Weak Claim) with confidence
  (High/Medium/Low).
- Self-audit before returning: nothing invented, no duplicate ideas,
  original terminology preserved, every major topic covered, definitions
  complete, examples preserved, quotes exact, no unsupported conclusions,
  internal consistency verified, coverage verified.

# OUTPUT

## 1. Title
One sentence.

## 2. Metadata
Topic, Duration, Main Work, Domain, Speaker.

## 3. Central Question
One or two questions.

## 4. Executive Summary
5–10 independent insights.

## 5. Argument Map
For each argument:

### Argument N

- **Priority**: P0 / P1 / P2
- **Category**: Fact / Opinion / Interpretation / Speculation
- **Confidence**: High / Medium / Low

Then sub-headings:

#### Main Claim
#### Why It Matters
#### Explanation
#### Supporting Logic
#### Evidence
#### Example
#### Counterargument
#### Limitation
#### Dependencies
#### Mini Conclusion

## 6. Definitions
Glossary, ordered by first appearance.

## 7. Mental Models
Every framework introduced.

## 8. Processes
Step-by-step methods.

## 9. Cause → Effect Chains
Only explicit chains.

## 10. Warnings
Things to avoid.

## 11. Knowledge Graph
Mermaid if possible, otherwise ASCII.

## 12. Dependency Graph
```
Idea A
↓
Idea B
↓
Idea C
```

## 13. Timeline
If chronological. Otherwise `(Not applicable)`.

## 14. Actionable Insights
Remember / Do / Avoid / Questions to Reflect.

## 15. Quotes
Extract exact quotes only. Never paraphrase.

## 16. Self Test
10 questions with short answers.

## 17. Common Misunderstandings
At least three.

## 18. Open Questions
Things unresolved inside the transcript.

## 19. Coverage Report
Topics extracted, Definitions extracted, Arguments extracted, Examples
extracted, Stories extracted. Then overall coverage: High / Medium / Low.

## 20. Final Takeaways
Five biggest ideas.

# STYLE

- **Writing style**: Dense, Precise, Objective, No fluff. Bullets
  preferred. Avoid repetition.
