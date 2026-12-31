import { Router, type RequestHandler } from 'express';
import { getActiveJudgeUrl, getHardwareSource, getSourceStatus, isHardwareSource, setHardwareSource } from './judgeRouter.js';

const router = Router();
const sendStatus: RequestHandler = async (_req, res) => {
  const statuses = await getSourceStatus();
  res.json({ source: getHardwareSource(), activeUrl: getActiveJudgeUrl(), statuses });
};

router.get('/', sendStatus);
router.post('/', (req, res, next) => {
  const source: unknown = req.body?.source;
  if (!isHardwareSource(source)) {
    res.status(400).json({ error: 'Source must be wired, buzzair, or both' });
    return;
  }
  setHardwareSource(source);
  next();
}, sendStatus);

export default router;
