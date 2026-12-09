/** Loads every vertical worker so they self-register. One import = every vertical worker (now including coupons and
 * gift cards, which had no worker at all until 9 Dec). */
import './ecommerce';
import './loans';
import './hotels';
import './flights';
import './food';
import './cab';
import './insurance';
import './grocery';
import './movies';
import './bus';
import './creditcards';
import './coupons';
import './giftcards';
import './account';
export { allVerticalWorkers, getVerticalWorker } from '../verticalWorker';
