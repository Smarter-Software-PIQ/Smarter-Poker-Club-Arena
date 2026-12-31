/**
 * Real results of the avatar creator, for a player who has not made one. The
 * photo is of an invented person: never put a player's photo or portrait here.
 */
import { mediaUrl } from '../../utils/mediaBase';
import './AvatarExamples.css';

const art = (name: string) => mediaUrl('images/avatar-examples/' + name + '.webp');

const PHOTO = { name: 'photo', alt: 'Example Photo', words: 'A Photo' };
const FROM_PHOTO = {
  name: 'from-photo',
  alt: 'Avatar Made From The Example Photo',
  words: 'Your Avatar',
};
const FROM_WORDS = {
  name: 'from-words',
  alt: 'Fox Avatar Made From A Description',
  words: '\u201cA Red Fox In A Blue Jacket\u201d',
};

/**
 * With `onCreate` it is one slim row for the gallery, where a phone leaves about
 * 200 pixels for the avatars themselves. Without it, the full version.
 */
export function AvatarExamples({ onCreate }: { onCreate?: () => void }) {
  const picture = (example: typeof PHOTO) => (
    <span>
      <img src={art(example.name)} alt={example.alt} width="320" height="320" loading="lazy" />
      {!onCreate && <small>{example.words}</small>}
    </span>
  );
  const pictures = (
    <span className="av-examples__row">
      {picture(PHOTO)}
      <span aria-hidden="true">&rarr;</span>
      {picture(FROM_PHOTO)}
      {picture(FROM_WORDS)}
    </span>
  );
  return onCreate ? (
    <button type="button" className="av-examples av-examples--slim" onClick={onCreate}>
      {pictures}
      <span className="av-examples__words">
        <strong>Your Photo Or Idea, Your Avatar</strong>
        <span className="av-examples__go">Create Yours</span>
      </span>
    </button>
  ) : (
    <div className="av-examples">
      <strong>See What You Can Create</strong>
      {pictures}
    </div>
  );
}
