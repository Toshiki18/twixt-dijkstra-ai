/*
 * Twixt engine (simplified rules)
 * - N x N board, 4 corners are unplayable.
 * - Red connects top edge (y=0) to bottom edge (y=N-1).
 * - Blue connects left edge (x=0) to right edge (x=N-1).
 * - Pegs link automatically to same-color pegs a "knight's move" away,
 *   as long as the connecting segment does not cross any existing link
 *   (of either color). This is a common simplification of real Twixt,
 *   which normally lets a player choose to omit a link; here every
 *   non-crossing link is created automatically for simplicity.
 * - No module bundler assumed: this file works both in the browser
 *   (attaches `Twixt` to `window`/global scope) and in Node (via
 *   module.exports) so the logic can be unit-tested headlessly.
 */
(function (root) {
  "use strict";

  var KNIGHT_OFFSETS = [
    [1, 2], [2, 1], [-1, 2], [-2, 1],
    [1, -2], [2, -1], [-1, -2], [-2, -1]
  ];

  function other(color) {
    return color === "R" ? "B" : "R";
  }

  function isCorner(x, y, N) {
    return (x === 0 || x === N - 1) && (y === 0 || y === N - 1);
  }

  function inBounds(x, y, N) {
    return x >= 0 && x < N && y >= 0 && y < N;
  }

  function idx(x, y, N) {
    return y * N + x;
  }

  function createGame(N, firstTurn) {
    N = N || 12;
    return {
      N: N,
      board: new Array(N * N).fill(null),
      links: [], // {x1,y1,x2,y2,color}
      turn: firstTurn || "R",
      winner: null,
      moveCount: 0,
      lastMove: null
    };
  }

  function cloneGame(game) {
    return {
      N: game.N,
      board: game.board.slice(),
      links: game.links.map(function (l) { return { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, color: l.color }; }),
      turn: game.turn,
      winner: game.winner,
      moveCount: game.moveCount,
      lastMove: game.lastMove
    };
  }

  function cellOwner(game, x, y) {
    if (!inBounds(x, y, game.N)) return undefined;
    return game.board[idx(x, y, game.N)];
  }

  // --- Segment intersection (proper crossing test, shared endpoints are NOT a crossing) ---
  function orientation(ax, ay, bx, by, cx, cy) {
    var val = (by - ay) * (cx - bx) - (bx - ax) * (cy - by);
    if (Math.abs(val) < 1e-9) return 0;
    return val > 0 ? 1 : 2;
  }

  function onSegment(ax, ay, bx, by, px, py) {
    return px <= Math.max(ax, bx) + 1e-9 && px >= Math.min(ax, bx) - 1e-9 &&
      py <= Math.max(ay, by) + 1e-9 && py >= Math.min(ay, by) - 1e-9;
  }

  function segmentsProperlyIntersect(p1, p2, p3, p4) {
    // Shared endpoint => not a crossing for our purposes.
    if ((p1.x === p3.x && p1.y === p3.y) || (p1.x === p4.x && p1.y === p4.y) ||
      (p2.x === p3.x && p2.y === p3.y) || (p2.x === p4.x && p2.y === p4.y)) {
      return false;
    }
    var o1 = orientation(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    var o2 = orientation(p1.x, p1.y, p2.x, p2.y, p4.x, p4.y);
    var o3 = orientation(p3.x, p3.y, p4.x, p4.y, p1.x, p1.y);
    var o4 = orientation(p3.x, p3.y, p4.x, p4.y, p2.x, p2.y);

    if (o1 !== o2 && o3 !== o4) return true;

    if (o1 === 0 && onSegment(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y)) return true;
    if (o2 === 0 && onSegment(p1.x, p1.y, p2.x, p2.y, p4.x, p4.y)) return true;
    if (o3 === 0 && onSegment(p3.x, p3.y, p4.x, p4.y, p1.x, p1.y)) return true;
    if (o4 === 0 && onSegment(p3.x, p3.y, p4.x, p4.y, p2.x, p2.y)) return true;

    return false;
  }

  function wouldCross(game, x1, y1, x2, y2) {
    var p1 = { x: x1, y: y1 }, p2 = { x: x2, y: y2 };
    for (var i = 0; i < game.links.length; i++) {
      var l = game.links[i];
      if (segmentsProperlyIntersect(p1, p2, { x: l.x1, y: l.y1 }, { x: l.x2, y: l.y2 })) {
        return true;
      }
    }
    return false;
  }

// --- "Setup" (kihonkei) recognition ---------------------------------
    // In real Twixt strategy, two pegs that are NOT a direct knight's move
    // apart can still be tactically "pre-connected": if their offset equals
    // the sum of two knight vectors a+b, then playing a peg at the empty
    // intermediate cell links them both at once. Because the 8 knight
    // vectors form a Sidon set (all pairwise sums are distinct), each such
    // offset has *exactly one* unordered decomposition {a,b} - but that
    // decomposition yields two different intermediate cells (P+a and P+b)
    // whenever a != b. That is exactly the "2 connecting spots" property
    // described for setups like oogeima/naname-niken/ikken-biraki/kosumi:
    // blocking one spot still leaves the other open. When a == b (e.g. two
    // knight-hops in the same direction, the "sanken-biraki/beam" shape)
    // there is only a single connecting spot, which is why that shape is
    // long-reaching but fragile once cut.
    //
    // OFFSET_DECOMP maps "dx,dy" -> array of 1 or 2 intermediate offsets.
    var OFFSET_DECOMP = (function () {
          var map = {};
          for (var i = 0; i < KNIGHT_OFFSETS.length; i++) {
                  for (var j = 0; j < KNIGHT_OFFSETS.length; j++) {
                            var a = KNIGHT_OFFSETS[i], b = KNIGHT_OFFSETS[j];
                            var dx = a[0] + b[0], dy = a[1] + b[1];
                            if (dx === 0 && dy === 0) continue;
                            var key = dx + "," + dy;
                            if (!map[key]) map[key] = [];
                            var exists = false;
                            for (var k = 0; k < map[key].length; k++) {
                                        if (map[key][k][0] === a[0] && map[key][k][1] === a[1]) { exists = true; break; }
                            }
                            if (!exists) map[key].push(a);
                  }
          }
          return map;
    })();
  
    // Given two pegs at (x1,y1) and (x2,y2), return the empty, in-bounds,
    // non-corner intermediate cell(s) that would link them both if played.
    function setupCellsForPair(game, x1, y1, x2, y2) {
          var dx = x2 - x1, dy = y2 - y1;
          var decs = OFFSET_DECOMP[dx + "," + dy];
          if (!decs) return [];
          var out = [];
          for (var i = 0; i < decs.length; i++) {
                  var cx = x1 + decs[i][0], cy = y1 + decs[i][1];
                  if (!inBounds(cx, cy, game.N) || isCorner(cx, cy, game.N)) continue;
                  if (cellOwner(game, cx, cy) !== null) continue;
                  out.push([cx, cy]);
          }
          return out;
    }
  
    function collectPegs(game, color) {
          var N = game.N, out = [];
          for (var x = 0; x < N; x++) {
                  for (var y = 0; y < N; y++) {
                            if (cellOwner(game, x, y) === color) out.push([x, y]);
                  }
          }
          return out;
    }
  
    // Sum, over all pairs of `color`'s pegs, of a small bonus for each
    // still-open setup-connecting cell: +0.4 for a fragile single-spot
    // "beam" connection, +0.8 for a robust two-spot setup that the
    // opponent cannot fully block with one move. This rewards the AI for
    // building (and threatens it for allowing the opponent to build)
    // these standard Twixt "kihonkei" shapes.
    function setupBonus(game, color) {
          var pegs = collectPegs(game, color);
          var bonus = 0;
          for (var i = 0; i < pegs.length; i++) {
                  for (var j = i + 1; j < pegs.length; j++) {
                            var cells = setupCellsForPair(game, pegs[i][0], pegs[i][1], pegs[j][0], pegs[j][1]);
                            if (cells.length === 1) bonus += 0.4;
                            else if (cells.length === 2) bonus += 0.8;
                  }
          }
          return bonus;
    }
  
    function candidateLinksFor(game, x, y, color) {
    var out = [];
    for (var i = 0; i < KNIGHT_OFFSETS.length; i++) {
      var dx = KNIGHT_OFFSETS[i][0], dy = KNIGHT_OFFSETS[i][1];
      var nx = x + dx, ny = y + dy;
      if (!inBounds(nx, ny, game.N)) continue;
      if (isCorner(nx, ny, game.N)) continue;
      if (cellOwner(game, nx, ny) !== color) continue;
      out.push([nx, ny]);
    }
    return out;
  }

  // --- Placing a move ---
  function isLegalMove(game, x, y, color) {
    if (game.winner) return false;
    if (color !== game.turn) return false;
    if (!inBounds(x, y, game.N)) return false;
    if (isCorner(x, y, game.N)) return false;
    return cellOwner(game, x, y) === null;
  }

  function checkWin(game, color) {
    var N = game.N;
    // Build adjacency via same-color links only.
    var adj = {};
    function key(x, y) { return x + "," + y; }
    for (var i = 0; i < game.links.length; i++) {
      var l = game.links[i];
      if (l.color !== color) continue;
      var ka = key(l.x1, l.y1), kb = key(l.x2, l.y2);
      if (!adj[ka]) adj[ka] = [];
      if (!adj[kb]) adj[kb] = [];
      adj[ka].push(kb);
      adj[kb].push(ka);
    }
    var starts = [];
    for (var x = 0; x < N; x++) {
      for (var y = 0; y < N; y++) {
        if (cellOwner(game, x, y) !== color) continue;
        if (color === "R" && y === 0) starts.push(key(x, y));
        if (color === "B" && x === 0) starts.push(key(x, y));
      }
    }
    if (starts.length === 0) return false;
    var visited = {};
    var queue = starts.slice();
    starts.forEach(function (s) { visited[s] = true; });
    while (queue.length) {
      var cur = queue.shift();
      var parts = cur.split(",");
      var cx = parseInt(parts[0], 10), cy = parseInt(parts[1], 10);
      if (color === "R" && cy === N - 1) return true;
      if (color === "B" && cx === N - 1) return true;
      var neighbors = adj[cur] || [];
      for (var j = 0; j < neighbors.length; j++) {
        if (!visited[neighbors[j]]) {
          visited[neighbors[j]] = true;
          queue.push(neighbors[j]);
        }
      }
    }
    return false;
  }

  function placeMove(game, x, y, color) {
    if (!isLegalMove(game, x, y, color)) {
      return { ok: false, reason: "illegal move" };
    }
    game.board[idx(x, y, game.N)] = color;
    var newLinks = [];
    var cands = candidateLinksFor(game, x, y, color);
    for (var i = 0; i < cands.length; i++) {
      var nx = cands[i][0], ny = cands[i][1];
      if (!wouldCross(game, x, y, nx, ny)) {
        var link = { x1: x, y1: y, x2: nx, y2: ny, color: color };
        game.links.push(link);
        newLinks.push(link);
      }
    }
    game.moveCount++;
    game.lastMove = { x: x, y: y, color: color };
    if (checkWin(game, color)) {
      game.winner = color;
    } else {
      game.turn = other(color);
    }
    return { ok: true, newLinks: newLinks };
  }

    // --- Dijkstra-based connection-cost evaluation ---
    // Shared Dijkstra core: computes, for `color`, the minimum "pegs
    // needed" cost to *occupy* every cell on the board, starting from one
    // edge (the color's start edge, or its end edge when useEndEdge is
    // true). Existing own pegs cost 0, empty cells cost 1, opponent pegs
    // (or a link that would cross an existing one) are impassable. This
    // mirrors the "virtual connection" heuristic used by strong
    // Twixt-playing programs. Run once from each edge, the two resulting
    // distance tables let us find not just the overall shortest-path cost
    // (see computeConnectionCost) but also exactly which cells any
    // shortest path must pass through (see getCriticalCells below).
    function dijkstraFrom(game, color, useEndEdge) {
          var N = game.N;
          function cost(x, y) {
                  var owner = cellOwner(game, x, y);
                  if (owner === color) return 0;
                  if (owner === null) return 1;
                  return Infinity; // occupied by opponent
          }
          function traversable(x, y) {
                  return inBounds(x, y, N) && !isCorner(x, y, N) && cost(x, y) !== Infinity;
          }

          // Dijkstra over cells; dist[] = min accumulated cost to *occupy* that cell.
          var dist = new Array(N * N).fill(Infinity);
          // Simple binary-heap-free Dijkstra (board is small, O(N^2) nodes ~140).
          var visited = new Array(N * N).fill(false);

          var startCells = [];
          for (var x = 0; x < N; x++) {
                  for (var y = 0; y < N; y++) {
                            if (!traversable(x, y)) continue;
                            var onEdge = useEndEdge
                              ? ((color === "R" && y === N - 1) || (color === "B" && x === N - 1))
                                        : ((color === "R" && y === 0) || (color === "B" && x === 0));
                            if (onEdge) startCells.push([x, y]);
                  }
          }
          startCells.forEach(function (c) {
                  var i = idx(c[0], c[1], N);
                  dist[i] = cost(c[0], c[1]);
          });

          for (var iter = 0; iter < N * N; iter++) {
                  // pick unvisited node with smallest dist
                  var u = -1, best = Infinity;
                  for (var i2 = 0; i2 < N * N; i2++) {
                            if (!visited[i2] && dist[i2] < best) { best = dist[i2]; u = i2; }
                  }
                  if (u === -1) break;
                  visited[u] = true;
                  var ux = u % N, uy = Math.floor(u / N);
                  if (!traversable(ux, uy)) continue;

                  for (var k = 0; k < KNIGHT_OFFSETS.length; k++) {
                            var vx = ux + KNIGHT_OFFSETS[k][0], vy = uy + KNIGHT_OFFSETS[k][1];
                            if (!traversable(vx, vy)) continue;
                            if (wouldCross(game, ux, uy, vx, vy)) continue; // future link would be blocked
                            var vIdx = idx(vx, vy, N);
                            var nd = dist[u] + cost(vx, vy);
                            if (nd < dist[vIdx]) dist[vIdx] = nd;
                  }
          }
          return dist;
    }

    // Returns the minimum number of *additional* pegs `color` needs to
    // complete a connection between its two edges (may be Infinity if
    // fully blocked).
    function computeConnectionCost(game, color) {
          var N = game.N;
          var dist = dijkstraFrom(game, color, false);
          var minEnd = Infinity;
          for (var x2 = 0; x2 < N; x2++) {
                  for (var y2 = 0; y2 < N; y2++) {
                            var onEndEdge = (color === "R" && y2 === N - 1) || (color === "B" && x2 === N - 1);
                            if (!onEndEdge) continue;
                            var d = dist[idx(x2, y2, N)];
                            if (d < minEnd) minEnd = d;
                  }
          }
          return minEnd; // may be Infinity if fully blocked
    }

    // --- Blocking / defense: find the opponent's chokepoints -----------
    // Runs Dijkstra from BOTH edges for `color` and combines the two
    // distance tables to find every empty cell that lies on at least one
    // of `color`'s current minimum-cost connection paths: a cell v is on
    // some shortest path exactly when (cost to reach v from the start
    // edge) + (cost to reach v from the end edge) - (v's own cost, since
    // it's counted in both halves) equals the overall shortest-path cost.
    // These are precisely the cells worth fighting over: if `color` is
    // the opponent, playing on one of them directly increases the
    // opponent's connection cost (a genuine block); if `color` is the
    // mover's own color, leaving one empty is a weakness the opponent can
    // exploit. Used by getCandidateMoves to make sure the search never
    // overlooks these cells just because they are far from existing pegs.
    function getCriticalCells(game, color) {
          var N = game.N;
          var minCost = computeConnectionCost(game, color);
          if (minCost === Infinity) return []; // already fully blocked either way
          var distS = dijkstraFrom(game, color, false);
          var distE = dijkstraFrom(game, color, true);
          var out = [];
          for (var x = 0; x < N; x++) {
                  for (var y = 0; y < N; y++) {
                            if (isCorner(x, y, N)) continue;
                            if (cellOwner(game, x, y) !== null) continue; // only empty cells are playable
                            var i = idx(x, y, N);
                            var ds = distS[i], de = distE[i];
                            if (ds === Infinity || de === Infinity) continue;
                            if (ds + de - 1 === minCost) out.push([x, y]);
                  }
          }
          return out;
    }
  // Secondary weight for the setup-shape bonus relative to the primary
    // Dijkstra connection-cost difference (which is expressed in whole
    // "pegs needed" units). Kept small so it mainly breaks ties between
    // moves of similar connection value, nudging the AI toward building
    // robust setups and contesting the opponent's, without overriding a
    // genuine shortest-path advantage.
    var SETUP_WEIGHT = 0.08;
  
    function evaluate(game, aiColor) {
    if (game.winner === aiColor) return 1000000;
    if (game.winner === other(aiColor)) return -1000000;
    var oppColor = other(aiColor);
    var myCost = computeConnectionCost(game, aiColor);
    var oppCost = computeConnectionCost(game, oppColor);
    var big = 100000;
    if (myCost === Infinity && oppCost === Infinity) return 0;
    if (myCost === Infinity) return -big;
    if (oppCost === Infinity) return big;
    var setupDiff = setupBonus(game, aiColor) - setupBonus(game, oppColor);
            return (oppCost - myCost) + setupDiff * SETUP_WEIGHT;
  }

  // --- Candidate move generation (bounded branching for search) ---
  function getCandidateMoves(game, color, limit) {
    var N = game.N;
    var hasAnyPeg = game.board.some(function (c) { return c !== null; });
    var out = [];
    if (!hasAnyPeg) {
      var cx = Math.floor(N / 2), cy = Math.floor(N / 2);
      for (var dx = -2; dx <= 2; dx++) {
        for (var dy = -2; dy <= 2; dy++) {
          var x = cx + dx, y = cy + dy;
          if (inBounds(x, y, N) && !isCorner(x, y, N)) out.push([x, y]);
        }
      }
      return out;
    }
    var seen = {};
    var RADIUS = 2;
    for (var px = 0; px < N; px++) {
      for (var py = 0; py < N; py++) {
        if (cellOwner(game, px, py) === null) continue;
        for (var ox = -RADIUS; ox <= RADIUS; ox++) {
          for (var oy = -RADIUS; oy <= RADIUS; oy++) {
            var nx = px + ox, ny = py + oy;
            if (!inBounds(nx, ny, N) || isCorner(nx, ny, N)) continue;
            if (cellOwner(game, nx, ny) !== null) continue;
            var k = nx + "," + ny;
            if (!seen[k]) { seen[k] = true; out.push([nx, ny]); }
          }
        }
      }
    }
    // Also make sure tactically important "setup" cells (see
        // setupCellsForPair above) are always considered as candidates, even
        // if they fall outside the RADIUS box - these can matter for either
        // completing the mover's own setups or for contesting the
        // opponent's, regardless of raw distance.
        [color, other(color)].forEach(function (c) {
                var pegs = collectPegs(game, c);
                for (var pi = 0; pi < pegs.length; pi++) {
                          for (var pj = pi + 1; pj < pegs.length; pj++) {
                                      var cells = setupCellsForPair(game, pegs[pi][0], pegs[pi][1], pegs[pj][0], pegs[pj][1]);
                                      for (var ci = 0; ci < cells.length; ci++) {
                                                    var cx = cells[ci][0], cy = cells[ci][1];
                                                    var ck = cx + "," + cy;
                                                    if (!seen[ck]) { seen[ck] = true; out.push([cx, cy]); }
                                      }
                          }
                }
        });
    // Also always consider both players' current shortest-path
        // chokepoints (see getCriticalCells): the mover's own, to defend
        // against being cut, and the opponent's, to block their most
        // efficient route - regardless of how far those cells are from any
        // existing peg.
        [color, other(color)].forEach(function (c) {
                var crit = getCriticalCells(game, c);
                for (var cri = 0; cri < crit.length; cri++) {
                          var crx = crit[cri][0], cry = crit[cri][1];
                          var crk = crx + "," + cry;
                          if (!seen[crk]) { seen[crk] = true; out.push([crx, cry]); }
                }
        });
        if (limit && out.length > limit) {
      // Order by quick single-move eval (from mover's perspective), keep best `limit`.
      var scored = out.map(function (c) {
        var g2 = cloneGame(game);
        placeMove(g2, c[0], c[1], color);
        var s = g2.winner === color ? 1000000 : evaluate(g2, color);
        return { c: c, s: s };
      });
      scored.sort(function (a, b) { return b.s - a.s; });
      out = scored.slice(0, limit).map(function (e) { return e.c; });
    }
    return out;
  }

  // --- Minimax with alpha-beta pruning ---
  // `totalDepth` is the depth the search started at; it stays fixed across
  // recursive calls so breadthList[level] always refers to the correct ply,
  // regardless of what `depth` (the *remaining* depth) is at this node.
  function minimax(game, depth, alpha, beta, color, aiColor, breadthList, totalDepth) {
    if (depth === 0 || game.winner) {
      return { score: evaluate(game, aiColor), move: null };
    }
    var level = totalDepth - depth; // 0-indexed ply number from the root
    var limit = breadthList[Math.min(level, breadthList.length - 1)];
    var moves = getCandidateMoves(game, color, limit);
    if (moves.length === 0) {
      return { score: evaluate(game, aiColor), move: null };
    }
    var isMax = color === aiColor;
    var bestScore = isMax ? -Infinity : Infinity;
    var bestMove = moves[0];

    for (var i = 0; i < moves.length; i++) {
      var mv = moves[i];
      var g2 = cloneGame(game);
      placeMove(g2, mv[0], mv[1], color);
      var score;
      if (g2.winner === aiColor) {
        score = 1000000 - level;
      } else if (g2.winner === other(aiColor)) {
        score = -1000000 + level;
      } else {
        var res = minimax(g2, depth - 1, alpha, beta, other(color), aiColor, breadthList, totalDepth);
        score = res.score;
      }
      if (isMax) {
        if (score > bestScore) { bestScore = score; bestMove = mv; }
        alpha = Math.max(alpha, score);
      } else {
        if (score < bestScore) { bestScore = score; bestMove = mv; }
        beta = Math.min(beta, score);
      }
      if (beta <= alpha) break;
    }
    return { score: bestScore, move: bestMove };
  }

  // depth: number of plies to search (1 = greedy, 2 = AI+opponent reply, 3 = +AI again, ...)
  // breadthList: candidate-count cap per ply, e.g. [12,8,5]
  function getAIMove(game, aiColor, depth, breadthList) {
    depth = depth || 2;
    breadthList = breadthList || [12, 8, 5, 4];
    // 1) Immediate winning move check (cheap safety net beyond search horizon/pruning).
    var N = game.N;
    for (var x = 0; x < N; x++) {
      for (var y = 0; y < N; y++) {
        if (!isLegalMove(game, x, y, aiColor)) continue;
        var g2 = cloneGame(game);
        placeMove(g2, x, y, aiColor);
        if (g2.winner === aiColor) return { x: x, y: y };
      }
    }
    var result = minimax(game, depth, -Infinity, Infinity, aiColor, aiColor, breadthList, depth);
    if (!result.move) {
      // fallback: any legal move
      for (var x2 = 0; x2 < N; x2++) {
        for (var y2 = 0; y2 < N; y2++) {
          if (isLegalMove(game, x2, y2, aiColor)) return { x: x2, y: y2 };
        }
      }
      return null;
    }
    return { x: result.move[0], y: result.move[1] };
  }

  var Twixt = {
    createGame: createGame,
    cloneGame: cloneGame,
    isCorner: isCorner,
    inBounds: inBounds,
    cellOwner: cellOwner,
    isLegalMove: isLegalMove,
    placeMove: placeMove,
    checkWin: checkWin,
    computeConnectionCost: computeConnectionCost,
    getCriticalCells: getCriticalCells,
    setupCellsForPair: setupCellsForPair,
    setupBonus: setupBonus,
    evaluate: evaluate,
    getCandidateMoves: getCandidateMoves,
    minimax: minimax,
    getAIMove: getAIMove,
    other: other,
    KNIGHT_OFFSETS: KNIGHT_OFFSETS
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = Twixt;
  } else {
    root.Twixt = Twixt;
  }
})(typeof window !== "undefined" ? window : this);
