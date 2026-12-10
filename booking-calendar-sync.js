import {randomBytes} from 'node:crypto';

export async function createBookingCalendarSync(slots, google) {
  await slots.createIndex({'calendarSync.state':1,'calendarSync.nextAt':1}, {
    partialFilterExpression: {'calendarSync.state': {$exists:true}},
  });
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    try {
      for (let count=0; count<5; count++) {
        const now = new Date(), lease = randomBytes(12).toString('hex');
        const booking = await slots.findOneAndUpdate({
          status:'confirmed','calendarSync.state':'pending','calendarSync.nextAt':{$lte:now},
        }, {
          $set:{'calendarSync.lease':lease,'calendarSync.nextAt':new Date(Date.now()+120000)},
          $inc:{'calendarSync.attempts':1},
        }, {sort:{'calendarSync.nextAt':1},returnDocument:'after'});
        if (!booking) return;
        const claimed = {_id:booking._id,'calendarSync.lease':lease};
        try {
          await google.syncBooking(booking);
          await slots.updateOne(claimed,{$set:{'calendarSync.state':'synced'},
            $unset:{'calendarSync.lease':'','calendarSync.error':'','calendarSync.nextAt':''}});
        } catch (error) {
          const attempts = booking.calendarSync.attempts;
          const state = error.status === 409 || attempts >= 5 ? 'attention' : 'pending';
          const message = error.status === 409 ? error.message : 'Google Calendar sync could not be verified.';
          await slots.updateOne(claimed,{$set:{'calendarSync.state':state,'calendarSync.error':message,
            'calendarSync.nextAt':new Date(Date.now()+60000*2**(attempts-1))},$unset:{'calendarSync.lease':''}});
        }
      }
    } finally {
      running = false;
    }
  }

  const kick = () => drain().catch(error => console.error('Booking calendar sync failed:',error.name));
  setInterval(kick,30000).unref();
  void kick();
  return {
    kick,
    async retry(id) {
      const result = await slots.updateOne({_id:id,status:'confirmed','calendarSync.state':'attention'},
        {$set:{'calendarSync.state':'pending','calendarSync.attempts':0,'calendarSync.nextAt':new Date()},
          $unset:{'calendarSync.error':''}});
      if (result.matchedCount) void kick();
      return Boolean(result.matchedCount);
    },
  };
}
