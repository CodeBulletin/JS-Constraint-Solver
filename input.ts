// export const h = (test, someFn) => (a: any, b: any, c: any, obj: any) => {
//   if (test === 1 || test.error != 0 || someFn && someFn(a, b, c, obj)) {
//     if (a < b) {
//       return c;
//     } else if (obj[c].flag >= 10) {
//       return obj[c].value;
//     } else if (a + b >= 42 - c) {
//       return a - b;
//     } else {
//       return 0;
//     }
//   } else {
//     return null;
//   }
// };

export const f = (x, y, cfg, arr, guardFn) => {
  // early exit via string compare
  if (cfg.mode === "off") {
    return 0;
  }

  let w = x + y;
  w += cfg.bias;

  // prefix + postfix mutation
  ++x;
  y++;

  // short-circuit OR with call
  if (w > 50 || (guardFn && guardFn(x, y))) {
    cfg.state = w - x;

    // nested AND with object + array
    if (arr[x] >= 10 && cfg.state < cfg.limit) {
      return cfg.state * 2;
    } else {
      arr[y] = arr[y] - cfg.state;
      return arr[y];
    }
  } else {
    w = w - cfg.decay;
  }

  // φ-merge happens here
  if (w <= 25 && cfg.level !== 0) {
    return w + cfg.level;
  } else {
    return w / 2;
  }
};
