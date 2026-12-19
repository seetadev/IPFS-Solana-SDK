import rateLimit from 'express-rate-limit'

export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // raised on the demo services, where an audience can share one address
  max: Number(process.env.API_RATE_LIMIT) || 100,
  message: { message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
})

// deposit routes buffer whole files before any payment, so they keep the
// original limit even though apiLimiter is raised
export const depositLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
})

export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  // 10 uploads per hour per IP. this should be okay. we can increase or reduce as time goes on.
  max: 10,
  message: { message: 'Too many upload requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
})

// export const authLimiter = rateLimit({
//   windowMs: 15 * 60 * 1000,
//   // 20 per 15 minutes
//   max: 20,
//   message: "Too many authentication attempts, please try again later",
//   standardHeaders: true,
//   legacyHeaders: false,
// });
