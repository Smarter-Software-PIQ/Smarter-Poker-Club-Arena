# server/src/engine/anOmahaFieldSamplerIsCoveredByTheFieldDrawLaw.law.test.ts

Every engine file that walks a range with the golden-ratio step is found from the source (not a hard-coded list), imports the Omaha field-draw streams (`HorseOmahaFieldDraws`), and, with every other user of those streams, is imported and exercised by `HorseOmahaFieldDrawsAreIndependent.law.test.ts`. A new multiway sampler that draws its field with the bettor's walk fails here. On the code before #13811 it fails on all five samplers.
