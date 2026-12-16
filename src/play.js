import crypto from 'node:crypto';
import { db } from './database/database.js';

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const activeGames = new Map();
const inFlightUsers = new Set();

function createShoe(decks = 6) {
  const shoe = [];
  for (let d = 0; d < decks; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        shoe.push({ rank, suit });
      }
    }
  }
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

export function calculateHandValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 'A') {
      aces++;
      total += 11;
    } else if (['K', 'Q', 'J'].includes(c.rank)) {
      total += 10;
    } else {
      total += parseInt(c.rank, 10);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

function isBlackjack(cards) {
  return cards.length === 2 && calculateHandValue(cards).total === 21;
}

function sanitizeGameState(game, revealDealer = false) {
  const playerVal = calculateHandValue(game.playerCards);
  const visibleDealerCards = revealDealer
    ? game.dealerCards
    : [game.dealerCards[0], { rank: '?', suit: '?', hidden: true }];
  const dealerVal = revealDealer
    ? calculateHandValue(game.dealerCards).total
    : calculateHandValue([game.dealerCards[0]]).total;

  return {
    status: game.status,
    outcome: game.outcome || null,
    bet: game.bet,
    payout: game.payout || 0,
    netFrogis: game.netFrogis || 0,
    playerCards: game.playerCards,
    playerTotal: playerVal.total,
    dealerCards: visibleDealerCards,
    dealerTotal: dealerVal,
    canDouble: game.status === 'playing' && game.playerCards.length === 2,
    frogis: game.frogisAfter
  };
}

async function settleGame(userId, game, outcome) {
  let payout = 0;
  if (outcome === 'blackjack') {
    payout = game.bet + Math.floor(game.bet * 1.5); // 3:2 payout
  } else if (outcome === 'win') {
    payout = game.bet * 2;
  } else if (outcome === 'push') {
    payout = game.bet;
  }

  const netFrogis = payout - game.bet;
  let frogisAfter = game.frogisAfter;
  if (payout > 0) {
    const res = await db.adjustUserFrogisAtomic(userId, payout);
    frogisAfter = res.frogis;
  } else {
    const profile = await db.getUserProfile(userId);
    frogisAfter = profile?.frogis || 0;
  }

  game.status = 'finished';
  game.outcome = outcome;
  game.payout = payout;
  game.netFrogis = netFrogis;
  game.frogisAfter = frogisAfter;
  activeGames.delete(userId);

  await db.recordBlackjackRecap(userId, {
    wagered: game.bet,
    netFrogis,
    outcome
  });
  await db.incrementWeeklyQuestProgress(userId, 'quest_blackjack', 1, 3);
  if (outcome === 'blackjack') {
    await db.unlockAchievement(userId, 'blackjack_natural');
  }

  return sanitizeGameState(game, true);
}

export async function getActiveBlackjackGame(userId) {
  const game = activeGames.get(userId);
  if (!game) return null;
  const profile = await db.getUserProfile(userId);
  game.frogisAfter = profile?.frogis || 0;
  return sanitizeGameState(game, false);
}

export async function startBlackjackGame(userId, rawBet) {
  if (inFlightUsers.has(userId)) {
    return { error: 'Bitte kurz warten, die letzte Aktion wird noch verarbeitet.' };
  }
  inFlightUsers.add(userId);
  try {
    if (activeGames.has(userId)) {
      return { error: 'Du hast noch eine offene Runde.', state: await getActiveBlackjackGame(userId) };
    }

    const bet = Number(rawBet);
    if (!Number.isInteger(bet) || bet < 10) {
      return { error: 'Mindesteinsatz beträgt 10 Frogis (nur ganze Zahlen).' };
    }

    const deduct = await db.adjustUserFrogisAtomic(userId, -bet);
    if (!deduct.ok) {
      return { error: `Nicht genug Frogis (aktuell: ${deduct.frogis}).` };
    }

    const shoe = createShoe(6);
    const playerCards = [shoe.pop(), shoe.pop()];
    const dealerCards = [shoe.pop(), shoe.pop()];

    const game = {
      userId,
      bet,
      shoe,
      playerCards,
      dealerCards,
      status: 'playing',
      frogisAfter: deduct.frogis
    };

    const playerBJ = isBlackjack(playerCards);
    const dealerBJ = isBlackjack(dealerCards);

    if (playerBJ || dealerBJ) {
      const outcome = playerBJ && dealerBJ ? 'push' : (playerBJ ? 'blackjack' : 'loss');
      const finalState = await settleGame(userId, game, outcome);
      return { state: finalState };
    }

    activeGames.set(userId, game);
    return { state: sanitizeGameState(game, false) };
  } finally {
    inFlightUsers.delete(userId);
  }
}

export async function playBlackjackAction(userId, action) {
  if (inFlightUsers.has(userId)) {
    return { error: 'Bitte kurz warten, die letzte Aktion wird noch verarbeitet.' };
  }
  inFlightUsers.add(userId);
  try {
    const game = activeGames.get(userId);
    if (!game || game.status !== 'playing') {
      return { error: 'Keine aktive Runde gefunden.' };
    }

    if (action === 'double') {
      if (game.playerCards.length !== 2) {
        return { error: 'Double ist nur mit den ersten zwei Karten möglich.' };
      }
      const extraDeduct = await db.adjustUserFrogisAtomic(userId, -game.bet);
      if (!extraDeduct.ok) {
        return { error: 'Nicht genug Frogis für Double.' };
      }
      game.bet *= 2;
      game.frogisAfter = extraDeduct.frogis;
      game.playerCards.push(game.shoe.pop());

      const pVal = calculateHandValue(game.playerCards).total;
      if (pVal > 21) {
        return { state: await settleGame(userId, game, 'loss') };
      }
      action = 'stand';
    }

    if (action === 'hit') {
      game.playerCards.push(game.shoe.pop());
      const pVal = calculateHandValue(game.playerCards).total;
      if (pVal > 21) {
        return { state: await settleGame(userId, game, 'loss') };
      }
      if (pVal < 21) {
        return { state: sanitizeGameState(game, false) };
      }
      action = 'stand';
    }

    if (action === 'stand') {
      while (calculateHandValue(game.dealerCards).total < 17) {
        game.dealerCards.push(game.shoe.pop());
      }
      const pVal = calculateHandValue(game.playerCards).total;
      const dVal = calculateHandValue(game.dealerCards).total;

      let outcome = 'loss';
      if (dVal > 21 || pVal > dVal) outcome = 'win';
      else if (pVal === dVal) outcome = 'push';

      return { state: await settleGame(userId, game, outcome) };
    }

    return { error: 'Ungültige Aktion.' };
  } finally {
    inFlightUsers.delete(userId);
  }
}
