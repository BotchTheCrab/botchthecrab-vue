const {Resend} = require('resend');
const {logger} = require('firebase-functions/logger');

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function createReplyNotificationHandler(database) {
  return async (event) => {
    const reply = event.data.val();
    if (!reply || !reply.postingId) {
      return;
    }

    const [postingsSnapshot, repliesSnapshot] = await Promise.all([
      database.ref('blog/postings').once('value'),
      database.ref('blog/replies').once('value'),
    ]);

    const postings = Object.values(postingsSnapshot.val() || {});
    const posting = postings.find((item) =>
      String(item.postingId) === String(reply.postingId)
    );
    if (!posting) {
      logger.warn('Reply notification posting not found', {
        postingId: reply.postingId,
        replyId: event.params.replyId,
      });
      return;
    }

    const replies = Object.values(repliesSnapshot.val() || {});
    const currentEmail = typeof reply.email === 'string'
      ? reply.email.trim().toLowerCase()
      : '';
    const recipients = replies
      .filter((item) =>
        item &&
        String(item.postingId) === String(reply.postingId) &&
        item.notify === true &&
        typeof item.email === 'string'
      )
      .map((item) => item.email.trim().toLowerCase())
      .filter((email) =>
        email &&
        email !== 'botch@botchthecrab.com' &&
        email !== currentEmail
      );

    recipients.unshift('botch@botchthecrab.com');

    const uniqueRecipients = [...new Set(recipients)];
    if (!process.env.RESEND_API_KEY) {
      throw new Error('RESEND_API_KEY is not configured');
    }

    const resend = new Resend(process.env.RESEND_API_KEY);
    const subject = `New Comment for "${posting.title}" [BotchTheCrab.com]`;
    const website = typeof reply.website === 'string' &&
      /^https?:\/\//i.test(reply.website)
      ? `<a href="${escapeHtml(reply.website)}">${escapeHtml(reply.website)}</a>`
      : '';

    const html = '<p>' +
      `<b>${escapeHtml(reply.poster)}</b> ${website ? `[${website}] ` : ''}` +
      `wrote the following on ${escapeHtml(reply.posted)}:<br /></p>` +
      `<p>${escapeHtml(reply.content).replace(/\n/g, '<br/>')}</p>` +
      `<p><a href="https://botchthecrab.com/posting/${encodeURIComponent(posting.postingId)}">View posting</a></p>` +
      '<hr style="margin: 2em 0 1em" />' +
      '<p><i>To unsubscribe to comments from this post, reply back with the word "Unsubscribe" and Botch will adjust your notification settings.</i></p>';

    await Promise.all(uniqueRecipients.map((recipient) =>
      resend.emails.send({
        from: 'reply@botchthecrab.com',
        to: recipient,
        subject,
        html,
      })
    ));

    logger.info('Reply notifications sent', {
      replyId: event.params.replyId,
      postingId: reply.postingId,
      recipientCount: uniqueRecipients.length,
    });
  };
}

module.exports = {createReplyNotificationHandler};
