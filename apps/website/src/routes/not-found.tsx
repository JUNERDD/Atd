import { NotFoundPage } from '../pages/not-found';
import { pageMeta } from '../seo/route-meta';

export const meta = pageMeta;

/** Any address the site does not have; prerendered once as `404.html`. */
export default NotFoundPage;
