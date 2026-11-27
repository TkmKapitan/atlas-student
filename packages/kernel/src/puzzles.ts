/**
 * Puzzles: the classic ones, for the fun of it — and because a student who enjoys thinking about
 * the thousand bottles thinks better about everything else.
 *
 * Each is written here in ATLAS's own words, with an answer that has been checked, two hints that
 * point without giving away, and a solution. A number answer is checked here, exactly; an answer
 * that is an explanation is checked by a model against the solution (services/puzzles.ts).
 */

export type PuzzleCategory = 'logic' | 'probability' | 'counting' | 'weighing' | 'number' | 'geometry';

export interface Puzzle {
  readonly id: string;
  readonly title: string;
  readonly category: PuzzleCategory;
  /** 1 a warm-up, 2 a proper puzzle, 3 a hard one. */
  readonly difficulty: 1 | 2 | 3;
  readonly text: string;
  /** The answer, short. */
  readonly answer: string;
  /** When the answer is a number, checked exactly (within a tolerance). */
  readonly value?: number;
  readonly tolerance?: number;
  readonly hints: readonly [string, string];
  readonly solution: string;
}

export const PUZZLES: readonly Puzzle[] = [
  {
    id: 'poison-bottles',
    title: 'A thousand bottles',
    category: 'logic',
    difficulty: 2,
    text: 'A king has 1000 bottles of wine for a feast tomorrow, and exactly one of them is poisoned. The poison shows no sign for exactly 24 hours, then kills. The feast is in 24 hours, so there is time for one round of tasting only. Tasters may sip from as many bottles as they like. What is the smallest number of tasters that can always identify the poisoned bottle?',
    answer: '10',
    value: 10,
    hints: ['Each taster ends the day in one of two states. How many different outcomes can n tasters produce?', 'Number the bottles in binary.'],
    solution: 'Number the bottles 0–999 in binary; 10 bits are enough because 2^10 = 1024 ≥ 1000. Taster k sips from every bottle whose k-th bit is 1. Tomorrow the set of tasters who died spells out the poisoned bottle\'s number in binary. Nine tasters give only 2^9 = 512 outcomes, fewer than 1000 bottles, so 10 is the minimum.',
  },
  {
    id: 'twelve-coins',
    title: 'Twelve coins, one fake',
    category: 'weighing',
    difficulty: 3,
    text: 'Twelve coins look identical, but one is counterfeit: it is either heavier or lighter than the others — you do not know which. With a two-pan balance (no weights), what is the smallest number of weighings that always finds the fake and tells whether it is heavy or light?',
    answer: '3',
    value: 3,
    hints: ['Each weighing has three outcomes, not two.', 'There are 24 possibilities (12 coins × heavy or light). How many can k weighings distinguish?'],
    solution: 'Each weighing ends left-heavy, right-heavy or balanced, so k weighings distinguish at most 3^k cases. There are 24 cases, and 3^2 = 9 < 24 ≤ 27 = 3^3. Three suffice: weigh 4 against 4; if they balance the fake is among the other 4, else among the 8 with its direction constrained; a careful second and third weighing (moving some coins across, replacing others with known-good ones) separates every remaining case.',
  },
  {
    id: 'two-eggs',
    title: 'Two eggs, a hundred floors',
    category: 'counting',
    difficulty: 3,
    text: 'You have two identical eggs and a 100-floor building. There is a highest floor from which an egg can be dropped without breaking (it might be none, it might be the top). An unbroken egg can be dropped again. What is the smallest number of drops that always finds that floor in the worst case?',
    answer: '14',
    value: 14,
    hints: ['If the first egg breaks, the second must test floors one by one.', 'If you allow n drops, the first drop should be from floor n, the next from n + (n − 1), and so on.'],
    solution: 'With n drops, drop the first egg from floor n, then n + (n−1), then n + (n−1) + (n−2)… — so that whenever it breaks, the second egg has exactly the drops left to scan the gap. This covers n + (n−1) + … + 1 = n(n+1)/2 floors. The least n with n(n+1)/2 ≥ 100 is 14 (14·15/2 = 105; 13·14/2 = 91).',
  },
  {
    id: 'bridge-torch',
    title: 'The bridge at night',
    category: 'logic',
    difficulty: 2,
    text: 'Four people must cross a rickety bridge at night. They have one torch, the bridge holds at most two at a time, and anyone crossing must carry or accompany the torch. They take 1, 2, 5 and 10 minutes to cross; a pair moves at the slower one\'s pace. What is the shortest total time for all four to get across?',
    answer: '17 minutes',
    value: 17,
    hints: ['Sending the fastest person back every time is not optimal.', 'Let the two slowest cross together.'],
    solution: '1 and 2 cross (2), 1 returns (1), 5 and 10 cross together (10), 2 returns (2), 1 and 2 cross (2): 2 + 1 + 10 + 2 + 2 = 17. The trick is pairing the two slow people so the 5 is hidden inside the 10.',
  },
  {
    id: 'monty-hall',
    title: 'Three doors',
    category: 'probability',
    difficulty: 1,
    text: 'A car is behind one of three doors, goats behind the other two. You pick door 1. The host, who knows where the car is, always opens one of the other doors to reveal a goat — here door 3 — and offers you the chance to switch to door 2. What is your probability of winning the car if you switch?',
    answer: '2/3',
    value: 2 / 3,
    tolerance: 0.01,
    hints: ['What was the chance your first pick was right?', 'Switching wins exactly when your first pick was wrong.'],
    solution: 'Your first pick is right with probability 1/3. The host\'s door gives no new information about that pick, because he can always show a goat. Switching wins whenever the first pick was wrong: probability 2/3.',
  },
  {
    id: 'birthday',
    title: 'Shared birthdays',
    category: 'probability',
    difficulty: 1,
    text: 'Ignoring leap years and assuming every birthday is equally likely, what is the smallest number of people in a room for which the probability that at least two share a birthday is more than one half?',
    answer: '23',
    value: 23,
    hints: ['Compute the probability that everyone\'s birthday is different.', 'Multiply (365/365)(364/365)(363/365)… until it falls below 1/2.'],
    solution: 'The probability that n birthdays are all different is 365·364·…·(365−n+1)/365^n. It drops below 1/2 first at n = 23 (about 0.493), so with 23 people a shared birthday is more likely than not.',
  },
  {
    id: 'twenty-five-horses',
    title: 'Twenty-five horses',
    category: 'logic',
    difficulty: 2,
    text: 'There are 25 horses and a track that races 5 at a time. There is no stopwatch — a race only tells you the finishing order of the five in it. What is the smallest number of races needed to find the three fastest horses, in order?',
    answer: '7',
    value: 7,
    hints: ['Five heats first, then race the five winners.', 'After that, only a handful of horses can still be in the top three.'],
    solution: 'Five heats (5 races), then a race of the five heat winners (6). Call the winner A1 — the fastest overall. Only five horses can still be 2nd or 3rd: A2, A3 (behind A1 in its heat), B1, B2 (the second-placed winner and its heat runner-up) and C1 (third-placed winner). One more race among them gives 2nd and 3rd: 7 races.',
  },
  {
    id: 'burning-ropes',
    title: 'Two burning ropes',
    category: 'logic',
    difficulty: 2,
    text: 'You have two ropes and a lighter. Each rope takes exactly 60 minutes to burn, but they burn unevenly — half of a rope does not take 30 minutes. How do you measure exactly 45 minutes?',
    answer: 'Light rope A at both ends and rope B at one end. When A is gone (30 min), light B\'s other end; B finishes 15 minutes later.',
    hints: ['A rope lit at both ends burns out in 30 minutes, however uneven it is.', 'Start the second rope at the same moment as the first.'],
    solution: 'Light both ends of rope A and one end of rope B together. A burns out after exactly 30 minutes. At that moment B has 30 minutes of burning left; light its other end too, and it burns out in 15 minutes. 30 + 15 = 45.',
  },
  {
    id: 'three-switches',
    title: 'Three switches, one bulb',
    category: 'logic',
    difficulty: 1,
    text: 'Outside a closed room are three switches; one of them controls a lamp inside. You may flip switches as you like, but you may enter the room only once. How do you find which switch controls the lamp?',
    answer: 'Switch 1 on for a few minutes, then off; switch 2 on; go in. Lit → 2. Off but warm → 1. Off and cold → 3.',
    hints: ['A lamp gives more than light.', 'Use time.'],
    solution: 'Turn switch 1 on for several minutes, turn it off, turn switch 2 on, and enter. If the lamp is on, it is switch 2; if it is off but the bulb is warm, switch 1; off and cold, switch 3.',
  },
  {
    id: 'lockers',
    title: 'A hundred lockers',
    category: 'number',
    difficulty: 2,
    text: 'A corridor has 100 closed lockers. Student 1 opens every locker. Student 2 toggles every 2nd locker, student 3 every 3rd, and so on, up to student 100, who toggles locker 100 only. How many lockers are open at the end?',
    answer: '10',
    value: 10,
    hints: ['Locker n is toggled once for every divisor of n.', 'Which numbers have an odd number of divisors?'],
    solution: 'Locker n ends open exactly when it was toggled an odd number of times, i.e. when n has an odd number of divisors. Divisors come in pairs d, n/d except when d = n/d, so only perfect squares have an odd count. The squares up to 100 are 1, 4, …, 100: ten lockers.',
  },
  {
    id: 'handshakes',
    title: 'Handshakes',
    category: 'counting',
    difficulty: 1,
    text: 'Ten people meet and every pair shakes hands exactly once. How many handshakes are there?',
    answer: '45',
    value: 45,
    hints: ['Each person shakes 9 hands.', 'Counting 10 × 9 counts every handshake twice.'],
    solution: 'Each handshake is a pair of people: C(10, 2) = 10·9/2 = 45.',
  },
  {
    id: 'chessboard',
    title: 'The mutilated chessboard',
    category: 'logic',
    difficulty: 2,
    text: 'Two diagonally opposite corner squares are cut from an 8×8 chessboard, leaving 62 squares. Can 31 dominoes, each covering two adjacent squares, cover the board exactly?',
    answer: 'No',
    hints: ['Look at the colours of the squares that were removed.', 'What does every domino cover, colour-wise?'],
    solution: 'No. Opposite corners have the same colour, so the board is left with 32 squares of one colour and 30 of the other. Every domino covers one black and one white square, so 31 dominoes cover 31 of each — impossible.',
  },
  {
    id: 'pirates',
    title: 'Five pirates and a hundred coins',
    category: 'logic',
    difficulty: 3,
    text: 'Five pirates, ranked A (most senior) to E, share 100 gold coins. The most senior pirate alive proposes a split; everyone votes, and if at least half vote yes (the proposer included) it is accepted. Otherwise the proposer is thrown overboard and the next proposes. Each pirate wants first to survive, then as much gold as possible, and, other things equal, prefers to see others thrown overboard. What does A propose?',
    answer: 'A 98, B 0, C 1, D 0, E 1',
    hints: ['Start from the end: what happens with only D and E?', 'A pirate votes yes if he gets more than he would after the proposer is gone.'],
    solution: 'With D and E only, D takes all 100 (his own vote is half). With C, D, E: C needs one more vote and buys E with 1 coin (E would get 0 otherwise): C 99, D 0, E 1. With B to E: B needs two votes and buys D with 1: B 99, C 0, D 1, E 0. With all five: A needs three votes and buys C and E with 1 each, since each would get 0 under B: A 98, B 0, C 1, D 0, E 1.',
  },
  {
    id: 'frog-well',
    title: 'The frog in the well',
    category: 'number',
    difficulty: 1,
    text: 'A frog is at the bottom of a 30-metre well. Every day it climbs 3 metres; every night it slips back 2. On which day does it get out?',
    answer: 'Day 28',
    value: 28,
    hints: ['It gains 1 metre per full day — but not on the last day.', 'Once it reaches the top during a day, the night no longer matters.'],
    solution: 'At the start of day k it is at k − 1 metres, and during that day it reaches k + 2. It gets out when k + 2 ≥ 30, so on day 28 — not day 30, because on the last day it does not slip back.',
  },
  {
    id: 'clock-angle',
    title: 'Quarter past three',
    category: 'geometry',
    difficulty: 1,
    text: 'What is the angle between the hour hand and the minute hand of a clock at 3:15?',
    answer: '7.5 degrees',
    value: 7.5,
    tolerance: 0.01,
    hints: ['The hour hand has moved since 3:00.', 'The hour hand moves 0.5° per minute.'],
    solution: 'The minute hand is at 90°. The hour hand is at 3·30° + 15·0.5° = 97.5°. The angle is 7.5°.',
  },
  {
    id: 'factorial-zeros',
    title: 'Zeros at the end of 100!',
    category: 'number',
    difficulty: 2,
    text: 'How many zeros does 100! (100 factorial) end with?',
    answer: '24',
    value: 24,
    hints: ['Each trailing zero is a factor 10 = 2 · 5.', 'There are more 2s than 5s; count the 5s, and remember 25 = 5 · 5.'],
    solution: 'Count factors of 5 in 1·2·…·100: ⌊100/5⌋ = 20 multiples of 5, plus ⌊100/25⌋ = 4 more for the multiples of 25. 20 + 4 = 24, and 2s are plentiful, so 100! ends in 24 zeros.',
  },
  {
    id: 'hats-in-a-line',
    title: 'A hundred hats in a line',
    category: 'logic',
    difficulty: 3,
    text: 'A hundred prisoners stand in a line, each seeing everyone in front of them but not themselves or anyone behind. Each wears a black or white hat. Starting from the back, each in turn says one word — "black" or "white" — heard by all; anyone who names their own hat colour is freed. They may agree a strategy beforehand. How many can be guaranteed freedom?',
    answer: '99',
    value: 99,
    hints: ['The first speaker cannot be helped — but can help everyone else.', 'One bit of information is enough: parity.'],
    solution: 'The last prisoner says "black" if they see an odd number of black hats, "white" otherwise (a 50% chance for themselves). Each next prisoner knows the parity of black hats ahead of the speaker, sees the hats in front of themselves, and has heard every colour called since — so they can deduce their own. 99 are guaranteed.',
  },
  {
    id: 'blue-eyes',
    title: 'The blue-eyed islanders',
    category: 'logic',
    difficulty: 3,
    text: 'On an island live 100 people with blue eyes and 100 with brown. Nobody knows their own eye colour, there are no mirrors, nobody speaks of it, and anyone who works out they have blue eyes must leave on the next night\'s ferry. Everyone is a perfect logician. One day a visitor announces to all: "At least one of you has blue eyes." What happens?',
    answer: 'All 100 blue-eyed people leave on the 100th night',
    value: 100,
    hints: ['Try it with one blue-eyed person, then with two.', 'Each night that nobody leaves tells everyone something.'],
    solution: 'By induction: if there were n blue-eyed people, they would all leave on night n. With one, they see no blue eyes and leave on night 1. With two, each sees one and waits; when nobody leaves on night 1, each realises they must be blue-eyed too, and both leave on night 2. With 100, all blue-eyed people leave together on the 100th night (the brown-eyed stay).',
  },
  {
    id: 'two-heads',
    title: 'Two heads in a row',
    category: 'probability',
    difficulty: 2,
    text: 'You toss a fair coin until you get two heads in a row. What is the expected number of tosses?',
    answer: '6',
    value: 6,
    hints: ['Let E be the expected number from scratch, and F the expected number after one head.', 'Write an equation for each.'],
    solution: 'Let E be the expected tosses from the start and F after a head. E = 1 + ½F + ½E and F = 1 + ½·0 + ½E. Then F = 1 + E/2, so E = 1 + ½(1 + E/2) + E/2, giving E/4 = 3/2 and E = 6.',
  },
  {
    id: 'broken-stick',
    title: 'Breaking a stick',
    category: 'probability',
    difficulty: 3,
    text: 'A stick is broken at two points chosen independently and uniformly along its length. What is the probability that the three pieces can form a triangle?',
    answer: '1/4',
    value: 0.25,
    tolerance: 0.005,
    hints: ['The pieces form a triangle exactly when no piece is longer than half the stick.', 'Draw the square of the two break points and shade where that holds.'],
    solution: 'The three pieces make a triangle iff every piece is shorter than 1/2. In the unit square of break points (x, y), that region is two triangles of total area 1/4. So the probability is 1/4.',
  },
  {
    id: 'two-children',
    title: 'Two children',
    category: 'probability',
    difficulty: 2,
    text: 'A family has two children. You are told that at least one of them is a boy. Assuming each child is a boy or a girl with equal probability, independently, what is the probability that both are boys?',
    answer: '1/3',
    value: 1 / 3,
    tolerance: 0.01,
    hints: ['List the equally likely families: BB, BG, GB, GG.', 'Which of them are still possible?'],
    solution: 'Of the four equally likely families BB, BG, GB, GG, "at least one boy" rules out only GG. Both are boys in one of the remaining three: 1/3.',
  },
  {
    id: 'missing-dollar',
    title: 'The missing dollar',
    category: 'logic',
    difficulty: 1,
    text: 'Three guests pay $30 for a room. The clerk realises the room costs $25 and gives the bellhop $5 to return. The bellhop keeps $2 and gives each guest $1 back. Each guest has now paid $9, so $27 in total; with the bellhop\'s $2 that is $29. Where is the missing dollar?',
    answer: 'There is none: the $27 already includes the bellhop\'s $2 ($25 + $2). Adding the $2 again is the mistake; $27 + $3 returned = $30.',
    hints: ['Where did the $27 the guests paid go?', 'Should the bellhop\'s $2 be added to the $27 or subtracted from it?'],
    solution: 'The guests paid $27: $25 to the hotel and $2 to the bellhop. Adding the $2 to the $27 counts it twice. The correct sum is $27 paid + $3 returned = $30.',
  },
  {
    id: 'nine-balls',
    title: 'Nine balls, one heavier',
    category: 'weighing',
    difficulty: 1,
    text: 'Of nine identical-looking balls, one is slightly heavier. With a two-pan balance, what is the smallest number of weighings that always finds it?',
    answer: '2',
    value: 2,
    hints: ['Split into three groups, not two.', 'A balanced weighing tells you something too.'],
    solution: 'Weigh 3 against 3. If one side is heavier, the ball is there; if they balance, it is among the other 3. Then weigh 1 against 1 of those three: the heavier one, or the one left out if they balance. Two weighings.',
  },
  {
    id: 'river-crossing',
    title: 'Wolf, goat and cabbage',
    category: 'logic',
    difficulty: 1,
    text: 'A farmer must take a wolf, a goat and a cabbage across a river in a boat that holds the farmer and one of them. Left alone, the wolf eats the goat and the goat eats the cabbage. What is the smallest number of one-way crossings?',
    answer: '7',
    value: 7,
    hints: ['The goat is the problem in both pairs.', 'Something may have to come back.'],
    solution: 'Goat over (1), back alone (2), wolf over (3), goat back (4), cabbage over (5), back alone (6), goat over (7). Seven crossings.',
  },
  {
    id: 'trains-and-fly',
    title: 'Two trains and a fly',
    category: 'number',
    difficulty: 1,
    text: 'Two trains 100 km apart head towards each other on the same track, each at 50 km/h. A fly starts at one train and flies at 75 km/h to the other, turns back instantly, and keeps zigzagging until the trains meet. How far does the fly travel in total?',
    answer: '75 km',
    value: 75,
    hints: ['Do not sum the zigzags.', 'How long until the trains meet?'],
    solution: 'The trains close at 100 km/h, so they meet after 1 hour. The fly flies for that hour at 75 km/h: 75 km.',
  },
  {
    id: 'penney',
    title: 'HHT against THH',
    category: 'probability',
    difficulty: 3,
    text: 'A fair coin is tossed repeatedly. Player A wins if Heads-Heads-Tails appears first; player B wins if Tails-Heads-Heads appears first. What is the probability that B wins?',
    answer: '3/4',
    value: 0.75,
    tolerance: 0.005,
    hints: ['If the first two tosses are both heads, who must win?', 'Once a tail has appeared, can HHT ever come first?'],
    solution: 'A wins only if the first two tosses are HH (probability 1/4): then the first tail completes HHT. If a T appears in the first two tosses, any later HH is preceded by a T, so THH appears before HHT can. B wins with probability 3/4.',
  },
  {
    id: 'knights-knaves',
    title: 'Knights and knaves',
    category: 'logic',
    difficulty: 1,
    text: 'On an island, knights always tell the truth and knaves always lie. You meet A and B. A says: "We are both knaves." What are A and B?',
    answer: 'A is a knave, B is a knight',
    hints: ['Could a knight say that?', 'If A lies, what is true instead?'],
    solution: 'A knight cannot say "we are both knaves" (it would make them a knave), so A is a knave and the statement is false: they are not both knaves. So B is a knight.',
  },
  {
    id: 'hundred-boxes',
    title: 'A hundred prisoners, a hundred boxes',
    category: 'probability',
    difficulty: 3,
    text: 'A hundred numbered prisoners. In a room are 100 boxes, each holding one of their numbers in random order. One at a time, each prisoner may open 50 boxes and must find their own number; they cannot communicate once it starts. All are freed only if every one succeeds. With the best strategy, roughly what is the probability that they all go free?',
    answer: 'About 31%',
    value: 0.31,
    tolerance: 0.02,
    hints: ['Random guessing gives (1/2)^100. A strategy can make their successes depend on each other.', 'Each prisoner starts at the box with their own number and follows the numbers inside.'],
    solution: 'Each prisoner opens the box with their own number, then the box named by the number inside, and so on — following the cycle of the permutation that contains them. Everyone succeeds exactly when the random permutation has no cycle longer than 50. That probability is 1 − (1/51 + 1/52 + … + 1/100) ≈ 0.312.',
  },
  {
    id: 'average-speed',
    title: 'Making up for lost time',
    category: 'number',
    difficulty: 2,
    text: 'You drive 60 km at 30 km/h. How fast must you drive the 60 km back to average 60 km/h over the whole 120 km?',
    answer: 'It is impossible',
    hints: ['How long may the whole trip take at an average of 60 km/h?', 'How long has the first half already taken?'],
    solution: 'Averaging 60 km/h over 120 km means taking 2 hours in total. The first 60 km at 30 km/h already took 2 hours, so no speed on the way back is enough.',
  },
  {
    id: 'ant-on-cube',
    title: 'The ant on the cube',
    category: 'geometry',
    difficulty: 2,
    text: 'An ant on the surface of a cube with edges 1 metre long walks from one corner to the diagonally opposite corner, staying on the surface. How long is the shortest path?',
    answer: '√5 ≈ 2.236 m',
    value: Math.sqrt(5),
    tolerance: 0.01,
    hints: ['Unfold the cube.', 'Two adjacent faces unfold into a 1 × 2 rectangle.'],
    solution: 'Unfold two adjacent faces into a 2 × 1 rectangle; the corners become opposite corners of it, and the shortest path is its diagonal: √(2² + 1²) = √5 ≈ 2.236 m.',
  },
  {
    id: 'bat-and-ball',
    title: 'The bat and the ball',
    category: 'number',
    difficulty: 1,
    text: 'A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much does the ball cost?',
    answer: '$0.05',
    value: 0.05,
    tolerance: 0.001,
    hints: ['It is not 10 cents.', 'Write ball = x, bat = x + 1.'],
    solution: 'x + (x + 1) = 1.10, so 2x = 0.10 and x = 0.05. The ball costs 5 cents and the bat $1.05.',
  },
  {
    id: 'lily-pads',
    title: 'The lily pads',
    category: 'number',
    difficulty: 1,
    text: 'A patch of lily pads doubles in size every day. It covers the whole lake on day 48. On which day did it cover half the lake?',
    answer: 'Day 47',
    value: 47,
    hints: ['Work backwards one day.', 'Doubling half gives the whole.'],
    solution: 'It doubles each day, so the day before it covered the whole lake it covered half: day 47.',
  },
];

/**
 * The numbers in a free answer, in order: "2/3", "%31", "31%", "0,25", "7.5 degrees" all read.
 * Percentages become fractions, so "31%" and "0.31" are the same answer.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const pattern = /(%\s*)?(-?\d+(?:[.,]\d+)?)(?:\s*\/\s*(\d+(?:[.,]\d+)?))?(\s*%)?|√\s*(\d+(?:[.,]\d+)?)/g;
  for (const m of text.matchAll(pattern)) {
    if (m[5] !== undefined) {
      out.push(Math.sqrt(Number(m[5].replace(',', '.'))));
      continue;
    }
    let value = Number(m[2]!.replace(',', '.'));
    if (m[3] !== undefined) value = value / Number(m[3].replace(',', '.'));
    if (m[1] !== undefined || m[4] !== undefined) value = value / 100;
    if (Number.isFinite(value)) out.push(value);
  }
  return out;
}

/**
 * A number answer, checked exactly: right when the last number in it is the answer, and "mentions"
 * when the answer appears earlier (as in "not 9, it is 10" — or "10, because 2^9 is too few"),
 * which a model then reads.
 */
export function checkNumber(puzzle: Puzzle, answer: string): 'right' | 'mentions' | 'wrong' | 'none' {
  if (puzzle.value === undefined) return 'none';
  const numbers = numbersIn(answer);
  if (numbers.length === 0) return 'none';
  const tolerance = puzzle.tolerance ?? 1e-9;
  const close = (x: number) => Math.abs(x - puzzle.value!) <= tolerance;
  if (close(numbers[numbers.length - 1]!)) return 'right';
  return numbers.some(close) ? 'mentions' : 'wrong';
}

/** One puzzle a day, the same all day: the first not yet solved or shown, in a fixed shuffle. */
export function puzzleOfTheDay(date: string, done: ReadonlySet<string>): Puzzle | null {
  const open = PUZZLES.filter((p) => !done.has(p.id));
  if (open.length === 0) return null;
  let h = 0;
  for (const c of date) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return open[h % open.length]!;
}
