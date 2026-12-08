import type { RequestHandler } from 'express';
import { allowedBrowserOrigins } from '../config/env';
import { ApiResponse } from '../utils/apiResponse';

/** Shared browser-origin and content-type policy for transactional domain routers. */
export const domainRequestPolicy: RequestHandler = (req,res,next) => {
 res.setHeader('Cache-Control','no-store');
 if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
  const origin=req.get('Origin');
  if(req.get('Sec-Fetch-Site')==='cross-site'||origin&&!allowedBrowserOrigins.includes(origin)) {
   res.status(403).json(ApiResponse.error('Request origin is not allowed.','FORBIDDEN'));return;
  }
  if(!req.is('application/json')) {res.status(415).json(ApiResponse.error('JSON request data is required.','INVALID_CONTENT_TYPE'));return;}
 }
 next();
};
